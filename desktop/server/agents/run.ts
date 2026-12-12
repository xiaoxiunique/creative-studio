import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentId } from '../types';
import type { AgentAdapter, AgentRunOptions } from './types';

export const DEFAULT_TIMEOUT = 20 * 60 * 1000;

export async function runCommand(argv: string[], cwd: string, timeoutMs: number, onLog?: (l: string) => void):
  Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(argv, { cwd, env: { ...process.env }, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill(); }, timeoutMs);
  const readLines = async (stream: ReadableStream<Uint8Array>, log: boolean) => {
    let all = '', buf = '';
    const dec = new TextDecoder();
    for await (const chunk of stream) {
      const s = dec.decode(chunk, { stream: true });
      all += s;
      if (log && onLog) {
        buf += s;
        const parts = buf.split('\n');
        buf = parts.pop()!;
        parts.forEach((l) => l && onLog(l));
      }
    }
    if (log && onLog && buf) onLog(buf);
    return all;
  };
  const [stdout, stderr] = await Promise.all([readLines(proc.stdout, true), readLines(proc.stderr, false)]);
  const code = await proc.exited;
  clearTimeout(timer);
  const name = argv[0];
  if (timedOut) throw new Error(`${name} 超过 ${Math.round(timeoutMs / 60000 * 10) / 10} 分钟没有完成`);
  if (code !== 0) throw new Error(`${name} 退出码 ${code}：${(stderr || stdout).slice(-500)}`);
  return { code, stdout, stderr };
}

/** Shared adapter: subclasses build argv tail and pick the final text out of JSON lines. */
export abstract class CliAdapter implements AgentAdapter {
  abstract id: AgentId;
  constructor(protected readonly bin: string[]) {}
  protected abstract args(opts: AgentRunOptions): string[];
  protected abstract finalText(events: any[]): string | undefined;

  command(opts: AgentRunOptions): string[] { return [...this.bin, ...this.args(opts)]; }

  async run(opts: AgentRunOptions): Promise<{ text: string }> {
    const { stdout } = await runCommand(this.command(opts), opts.cwd, opts.timeoutMs ?? DEFAULT_TIMEOUT, opts.onLog);
    const events = stdout.split('\n').flatMap((l) => {
      try { return [JSON.parse(l)]; } catch { return []; }
    });
    const text = this.finalText(events);
    if (text === undefined) throw new Error(`${this.id} 没有给出最终回答`);
    return { text };
  }

  async ask(prompt: string, opts: { model?: string; timeoutMs?: number } = {}): Promise<string> {
    const cwd = mkdtempSync(join(tmpdir(), 'shizhen-ask-'));
    return (await this.run({ cwd, prompt, ...opts })).text;
  }
}
