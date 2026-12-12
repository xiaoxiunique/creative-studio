import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentRunOptions } from '../server/agents/types';
import { resetStoresForTest } from '../server/store';

export function freshHome() {
  process.env.SHIZHEN_HOME = mkdtempSync(join(tmpdir(), 'shizhen-'));
  resetStoresForTest();
}

/** Fake agent: `answer` returns ask() text; `act` runs inside run() to edit files in cwd. */
export function fakeAgent(opts: { answer?: (prompt: string) => string; act?: (o: AgentRunOptions) => void | Promise<void> } = {}):
  AgentAdapter & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    id: 'claude',
    prompts,
    command: () => ['fake'],
    async run(o) { prompts.push(o.prompt); await opts.act?.(o); return { text: opts.answer?.(o.prompt) ?? '好了' }; },
    async ask(p) { prompts.push(p); return opts.answer?.(p) ?? '{}'; },
  };
}
