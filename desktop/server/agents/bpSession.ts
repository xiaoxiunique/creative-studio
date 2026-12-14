// 试验：每个对话一个常驻的 `bp --rpc`。短系统提示词、不带工具、不思考，省掉每轮的启动和代码提示词。
// 由 SHIZHEN_CHAT=bp 打开；关掉就回到每轮启动一次的助手。
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Subprocess } from 'bun';
import { cliEnv } from './run';
import type { AgentAdapter, AgentRunOptions, AskOptions } from './types';

const MODEL = process.env.SHIZHEN_CHAT_MODEL || 'go4/deepseek-v4.1-flash';
const IDLE_MS = 10 * 60_000;
const SYSTEM = '你是拾帧的创作搭档，陪作者把随手记下的想法和素材变成视频。说话简短、自然、具体。'
  + '每条用户消息里会给出这一轮的规则和项目上下文，严格按其中要求的格式输出。';

type Turn = { onLog?: (line: string) => void; text: string; done(text: string): void; fail(e: Error): void };
type Session = { proc: Subprocess<'pipe', 'pipe', 'ignore'>; turn?: Turn; idle?: Timer };

const sessions = new Map<string, Session>();
let systemFile: string | undefined;

function system() {
  if (systemFile) return systemFile;
  const dir = join(tmpdir(), 'shizhen-bp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(systemFile = join(dir, 'system.txt'), SYSTEM);
  return systemFile;
}

function open(key: string): Session {
  const live = sessions.get(key);
  if (live && live.proc.exitCode === null) return live;
  const proc = Bun.spawn(['bp', '--rpc', '--no-tools', '--no-session', '--thinking', 'off', '--model', MODEL,
    '--system-file', system(), '--cwd', tmpdir()], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', env: cliEnv('bp') });
  const session: Session = { proc };
  sessions.set(key, session);
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        const turn = session.turn;
        if (!turn || !line.trim()) continue;
        turn.onLog?.(line);
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'message_update' && e.delta?.kind === 'text') turn.text += e.delta.text;
        else if (e.type === 'message_start') turn.text = '';
        else if (e.type === 'turn_end') {
          session.turn = undefined;
          if (e.reason === 'error') turn.fail(Error('助手出错了'));
          else turn.done(turn.text);
        }
      }
    }
    session.turn?.fail(Error('助手进程已退出'));
    session.turn = undefined;
    if (sessions.get(key) === session) sessions.delete(key);
  })();
  return session;
}

export function bpSession(key: string): AgentAdapter {
  return {
    id: 'bp',
    command: () => ['bp', '--rpc'],
    run: (_o: AgentRunOptions) => Promise.reject(Error('常驻会话只用于聊天')),
    ask(prompt: string, opts: AskOptions = {}) {
      const session = open(key);
      clearTimeout(session.idle);
      return new Promise<string>((resolve, reject) => {
        const finish = () => {
          opts.signal?.removeEventListener('abort', abort);
          session.idle = setTimeout(() => { session.proc.stdin.end(); sessions.delete(key); }, IDLE_MS);
        };
        const abort = () => session.proc.stdin.write(JSON.stringify({ type: 'abort' }) + '\n');
        session.turn = { onLog: opts.onLog, text: '',
          done: (text) => { finish(); resolve(text); },
          fail: (e) => { finish(); reject(e); } };
        opts.signal?.addEventListener('abort', abort, { once: true });
        session.proc.stdin.write(JSON.stringify({ type: 'prompt', message: prompt }) + '\n');
        session.proc.stdin.flush();
      });
    },
  };
}
