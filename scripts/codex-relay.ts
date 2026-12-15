#!/usr/bin/env bun
// 接力本机的 Codex 会话：看它是否在跑、等它空闲、给同一个会话追加任务、等任务完成。
//
//   bun scripts/codex-relay.ts status [会话]            是否在跑、最近一次请求和回复
//   bun scripts/codex-relay.ts wait   [会话]            等当前任务结束，打印最后的回复
//   bun scripts/codex-relay.ts send   [会话] <文字|@文件>  等空闲后追加任务，跑完打印回复（阻塞）
//
// 省略会话时取上级工作区内最近更新的交互会话，可用 CODEX_RELAY_WORKSPACE 指定工作区目录。
// 会话在 amux（rmux）里运行时，直接往那个窗格输入任务并回车；
// 会话在 Codex 桌面 App 里打开时（App 持有写锁），用 codex://threads/<id>?prompt= 填入输入框再按回车；
// 否则用 `codex exec resume` 在后台追加一轮。两种方式都写进同一份会话记录。
// 状态判断只读会话记录的末尾：最后一个 task_started 之后没有 task_complete / turn_aborted 就算在跑。
import { Database } from 'bun:sqlite';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const HOME = join(homedir(), '.codex');
const WORKSPACE = resolve(process.env.CODEX_RELAY_WORKSPACE || join(import.meta.dir, '../..'));
const LOGS = resolve(import.meta.dir, '../.cache/codex-relay');
const POLL = 15_000;
// A rollout written to in the last minute is still busy even if the tail looks finished.
const QUIET = 60_000;

type Thread = { id: string; rollout: string; cwd: string; sandbox: string; model: string };

function thread(id?: string): Thread {
  const db = new Database(join(HOME, 'state_5.sqlite'), { readonly: true });
  const row = (id
    ? db.query('SELECT id, rollout_path, cwd, sandbox_policy, model FROM threads WHERE id = ? OR name = ?').get(id, id)
    : db.query(`SELECT id, rollout_path, cwd, sandbox_policy, model FROM threads
        WHERE source IN ('cli', 'vscode') AND archived = 0 AND (cwd = ? OR instr(cwd, ?) = 1)
        ORDER BY updated_at DESC LIMIT 1`).get(WORKSPACE, join(WORKSPACE, '/'))) as any;
  db.close();
  if (!row) throw new Error(id ? `没有会话 ${id}` : '没有找到最近的交互会话');
  return { id: row.id, rollout: row.rollout_path, cwd: row.cwd, sandbox: row.sandbox_policy, model: row.model };
}

function tail(file: string, bytes = 4_000_000) {
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(Math.min(bytes, size));
  readSync(fd, buf, 0, buf.length, size - buf.length);
  closeSync(fd);
  return buf.toString('utf8').split('\n').slice(size > bytes ? 1 : 0).flatMap(l => {
    try { return [JSON.parse(l)]; } catch { return []; }
  });
}

// The lock file outlives its writer; only an open rollout file proves a live writer.
function appHolds(t: Thread) {
  const r = Bun.spawnSync(['lsof', '-t', t.rollout], { stdout: 'pipe' });
  return r.stdout.toString().trim().length > 0;
}

const textOf =(content: any[]) => (content ?? []).map(c => c?.text ?? '').join('');

const MARKS = new Set(['task_started', 'task_complete', 'turn_aborted']);

// One long turn can write tens of megabytes of tool output; widen until a turn boundary is in view.
function recent(file: string) {
  const size = statSync(file).size;
  for (let bytes = 4_000_000; ; bytes *= 4) {
    const events = tail(file, bytes);
    if (bytes >= size || events.some(e => e.type === 'event_msg' && MARKS.has(e.payload?.type))) return events;
  }
}

function status(t: Thread) {
  const events = recent(t.rollout);
  let running = false, request = '', reply = '', at = '';
  for (const e of events) {
    const p = e.payload ?? {};
    if (e.type === 'event_msg' && p.type === 'task_started') { running = true; at = e.timestamp; }
    if (e.type === 'event_msg' && (p.type === 'task_complete' || p.type === 'turn_aborted')) {
      running = false; at = e.timestamp; reply = p.last_agent_message ?? (p.type === 'turn_aborted' ? '（已中断）' : reply);
    }
    if (e.type === 'response_item' && p.type === 'message' && p.role === 'user') {
      const text = textOf(p.content);
      if (!text.startsWith('<')) request = text.split('## My request:').at(-1)!.trim();
    }
  }
  // A started turn stays running through long silent commands; a fresh write after completion means a new turn is starting.
  const idleFor = Date.now() - statSync(t.rollout).mtimeMs;
  return { running: running || (idleFor < QUIET && !reply), request, reply, at, idleFor };
}

function show(t: Thread) {
  const s = status(t);
  console.log(`会话 ${t.id}（${t.model}）  ${s.running ? '运行中' : '空闲'} · ${Math.round(s.idleFor / 1000)} 秒前有写入`);
  console.log(`最近请求：${s.request.slice(0, 300)}`);
  console.log(`最近回复（${s.at}）：\n${s.reply}`);
  return s;
}

async function idle(t: Thread) {
  let said = false;
  for (;;) {
    const s = status(t);
    if (!s.running) return s;
    if (!said) { console.log(`等待会话空闲：${s.request.slice(0, 80)}`); said = true; }
    await Bun.sleep(POLL);
  }
}

// The desktop app holds the thread's writer lock while it is open; type into its composer instead.
async function sendViaApp(t: Thread, prompt: string) {
  const startedBefore = tail(t.rollout).filter(e => e.payload?.type === 'task_started').length;
  const url = `codex://threads/${t.id}?prompt=${encodeURIComponent(prompt)}`;
  if (Bun.spawnSync(['open', url]).exitCode !== 0) throw new Error('无法打开 Codex 桌面 App');
  await Bun.sleep(2500);
  // Open Computer Use has the Accessibility grant that osascript lacks. Confirm the composer holds this prompt first.
  const ocu = (calls: object[]) => {
    const r = Bun.spawnSync(['ocu', 'call', '--calls', JSON.stringify(calls)], { stdout: 'pipe', stderr: 'pipe' });
    const out = r.stdout.toString();
    if (r.exitCode !== 0 || out.includes('"isError" : true')) throw new Error('Open Computer Use 调用失败：' + (r.stderr.toString() || out).slice(-500));
    return out;
  };
  const state = ocu([{ tool: 'get_app_state', args: { app: 'ChatGPT' } }]);
  const head = prompt.slice(0, 20).replace(/\s+/g, ' ');
  const tree = JSON.parse(state)[0]?.result?.content?.[0]?.text ?? '';
  const line = tree.split('\n').find((l: string) => l.includes('文本输入区') && l.includes(head));
  const index = line?.match(/^\s*(\d+) /)?.[1];
  if (!index) throw new Error('没有在 Codex App 输入框里找到这条任务，请检查 App');
  ocu([{ tool: 'get_app_state', args: { app: 'ChatGPT' } }, { tool: 'click', args: { app: 'ChatGPT', element_index: +index } },
    { tool: 'press_key', args: { app: 'ChatGPT', key: 'Return' } }]);
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(3000);
    const started = tail(t.rollout).filter(e => e.payload?.type === 'task_started').length;
    if (started > startedBefore) { console.log('Codex App 已开始执行'); return; }
  }
  throw new Error('已填入 Codex App 输入框，但 60 秒内没有开始执行，请检查 App');
}

// The rmux pane whose process (or one of its children) holds the rollout open.
function amuxPane(t: Thread) {
  const holders = Bun.spawnSync(['lsof', '-t', t.rollout], { stdout: 'pipe' }).stdout.toString().split('\n').filter(Boolean);
  const panes = new Map(Bun.spawnSync(['rmux', 'list-panes', '-a', '-F', '#{pane_pid} #{session_name}'], { stdout: 'pipe' })
    .stdout.toString().split('\n').filter(Boolean).map(l => l.split(' ') as [string, string]));
  for (let pid of holders) {
    for (let hops = 0; pid && pid !== '1' && hops < 10; hops++) {
      if (panes.has(pid)) return panes.get(pid)!;
      pid = Bun.spawnSync(['ps', '-o', 'ppid=', '-p', pid], { stdout: 'pipe' }).stdout.toString().trim();
    }
  }
}

async function started(t: Thread, before: number) {
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(3000);
    if (tail(t.rollout).filter(e => e.payload?.type === 'task_started').length > before) return;
  }
  throw new Error('任务已发出，但 60 秒内没有开始执行，请检查会话');
}

async function send(t: Thread, prompt: string) {
  await idle(t);
  const pane = amuxPane(t);
  if (pane) {
    // The TUI submits on Enter, so the task travels as one line.
    const before = tail(t.rollout).filter(e => e.payload?.type === 'task_started').length;
    Bun.spawnSync(['rmux', 'send-keys', '-t', pane, '-l', prompt.replace(/\s*\n\s*/g, ' ')]);
    await Bun.sleep(1000);
    Bun.spawnSync(['rmux', 'send-keys', '-t', pane, 'Enter']);
    await started(t, before);
    console.log(`已在 amux 会话 ${pane} 开始执行`);
    const s = await idle(t);
    console.log(`完成。最后回复：\n${s.reply}`);
    return;
  }
  if (existsSync(join(HOME, 'thread-writer-locks', t.id + '.lock')) && appHolds(t)) {
    console.log('会话正在 Codex 桌面 App 中打开，通过 App 提交');
    await sendViaApp(t, prompt);
    const s = await idle(t);
    console.log(`完成。最后回复：\n${s.reply}`);
    return;
  }
  mkdirSync(LOGS, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const log = join(LOGS, `${stamp}.jsonl`), last = join(LOGS, `${stamp}.last.txt`);
  // Keep the session's own permissions: a thread created without a sandbox resumes without one.
  const bypass = JSON.parse(t.sandbox || '{}').type === 'disabled' ? ['--dangerously-bypass-approvals-and-sandbox'] : [];
  const argv = ['codex', 'exec', 'resume', ...bypass, '--json', '--skip-git-repo-check', '-o', last, t.id, prompt];
  console.log(`已提交到会话 ${t.id}，日志 ${log}`);
  const proc = Bun.spawn(argv, { cwd: t.cwd, stdout: Bun.file(log), stderr: 'pipe', stdin: 'ignore', env: { ...process.env } });
  const code = await proc.exited;
  const err = await new Response(proc.stderr).text();
  const reply = existsSync(last) ? readFileSync(last, 'utf8').trim() : '';
  if (code !== 0) {
    console.error(`codex 退出码 ${code}\n${err.slice(-2000)}`);
    process.exit(1);
  }
  console.log(`完成。最后回复：\n${reply}`);
}

const [cmd, ...rest] = process.argv.slice(2);
const looksLikeId = (s?: string) => !!s && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(s);
const id = looksLikeId(rest[0]) ? rest.shift() : undefined;
try {
  const t = thread(id);
  if (cmd === 'status') show(t);
  else if (cmd === 'wait') { await idle(t); show(t); }
  else if (cmd === 'send' && rest.length) {
    const arg = rest.join(' ');
    await send(t, arg.startsWith('@') ? readFileSync(arg.slice(1), 'utf8') : arg);
  } else {
    console.error('用法：bun scripts/codex-relay.ts status|wait [会话] | send [会话] <文字|@文件>');
    process.exit(2);
  }
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
