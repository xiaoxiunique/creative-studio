import { listProjectReplies } from '../server/projectChat';
import type { ProjectReply } from '../server/types';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentRunOptions } from '../server/agents/types';
import { setRecognizerForTest } from '../server/media/speech';
import { resetStoresForTest } from '../server/store';

export function freshHome() {
  process.env.SHIZHEN_HOME = mkdtempSync(join(tmpdir(), 'shizhen-'));
  resetStoresForTest();
  setRecognizerForTest(async () => []);
}

export function writeCaptions(cwd: string) {
  writeFileSync(join(cwd, 'shared/captions.mjs'), `
    import {useFonts} from '../../../../lib/fonts.mjs';
    useFonts('pingfang');
    export function caption(c,t,dur,text) {
      c.fillStyle='#121212'; c.fillRect(0,1580,1080,220);
      c.font='bold 66px "PingFang SC"'; c.fillStyle='#fff';
      c.fillText(text,100,1700,880);
    }`);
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

// /chat acknowledges durable delivery. Tests about the assistant's decision need the later snapshot.
export async function completedReply(receipt: ProjectReply) {
  let reply = receipt;
  while (reply.status === 'pending') {
    await Bun.sleep(5);
    reply = listProjectReplies(receipt.projectId, receipt.conversationId).find(r => r.id === receipt.id)!;
  }
  return reply;
}
