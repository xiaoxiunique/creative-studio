#!/usr/bin/env bun
// 给 amux 里的 agent 会话派活、等它做完（bp、agy、Claude 等；Codex 主会话用 codex-relay.ts）。
//
//   bun scripts/amux-agent.ts status <会话>          amux 判断的状态 + 窗格最后几行
//   bun scripts/amux-agent.ts send   <会话> <文字>   输入任务并回车，确认它开始干活
//   bun scripts/amux-agent.ts wait   <会话>          等到不再 running（连续 3 次读到同一结论），打印窗格末尾
//
// 状态取自 amux serve 的 /api/snapshot（默认 http://127.0.0.1:8787，可用 AMUX_URL 覆盖）。
const URL = process.env.AMUX_URL ?? 'http://127.0.0.1:8787';
const POLL = 15_000;

async function state(session: string) {
  const res = await fetch(URL + '/api/snapshot', { signal: AbortSignal.timeout(10_000) });
  const panes: { session: string; status: string }[] = (await res.json()).panes ?? [];
  const pane = panes.find(p => p.session === session);
  if (!pane) throw new Error(`amux 里没有会话 ${session}`);
  return pane.status;
}

function screen(session: string, lines = 12) {
  const out = Bun.spawnSync(['rmux', 'capture-pane', '-p', '-t', session], { stdout: 'pipe' }).stdout.toString();
  return out.split('\n').filter(l => l.trim()).slice(-lines).join('\n');
}

async function send(session: string, text: string) {
  await state(session);
  Bun.spawnSync(['rmux', 'send-keys', '-t', session, '-l', text.replace(/\s*\n\s*/g, ' ')]);
  await Bun.sleep(1000);
  Bun.spawnSync(['rmux', 'send-keys', '-t', session, 'Enter']);
  for (let i = 0; i < 12; i++) {
    await Bun.sleep(5000);
    if (await state(session) === 'running') { console.log(`${session} 已开始执行`); return; }
  }
  throw new Error(`${session} 60 秒内没有进入 running，窗格：\n${screen(session)}`);
}

async function wait(session: string) {
  let same = 0, last = '';
  for (;;) {
    const s = await state(session).catch(() => 'unknown');
    same = s === last ? same + 1 : 1;
    last = s;
    if (s !== 'running' && s !== 'unknown' && same >= 3) break;
    await Bun.sleep(POLL);
  }
  console.log(`${session}：${last}\n${screen(session, 30)}`);
}

const [cmd, session, ...rest] = process.argv.slice(2);
try {
  if (!session) throw new Error('用法：bun scripts/amux-agent.ts status|wait <会话> | send <会话> <文字>');
  if (cmd === 'status') console.log(`${session}：${await state(session)}\n${screen(session)}`);
  else if (cmd === 'send' && rest.length) await send(session, rest.join(' '));
  else if (cmd === 'wait') await wait(session);
  else throw new Error('用法：bun scripts/amux-agent.ts status|wait <会话> | send <会话> <文字>');
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
