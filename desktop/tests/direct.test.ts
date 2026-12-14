import { afterAll, expect, test } from 'bun:test';
import { directAgent } from '../server/agents/direct';
import { partialReply } from '../server/agents/chatStream';

const chunks = ['{"reply":"海', '边的', '清晨"', ',"action":"reply"}'];
let body: any;
const server = Bun.serve({ port: 0, async fetch(req) {
  body = await req.json();
  const stream = new ReadableStream({ async start(c) {
    for (const part of chunks) { c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`)); await Bun.sleep(5); }
    c.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); c.close();
  } });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
} });
afterAll(() => server.stop());

test('direct chat streams deltas in the bp event shape and returns the whole answer', async () => {
  const agent = directAgent({ SHIZHEN_LLM_BASE_URL: `http://127.0.0.1:${server.port}`, SHIZHEN_LLM_API_KEY: 'k', SHIZHEN_LLM_MODEL: 'm' });
  const lines: string[] = [];
  const text = await agent.ask('hi', { onLog: l => lines.push(l) });
  expect(text).toBe(chunks.join(''));
  expect(body.model).toBe('m');
  expect(body.stream).toBe(true);
  const deltas = lines.map(l => JSON.parse(l)).filter(e => e.type === 'message_update').map(e => e.delta.text);
  expect(deltas).toEqual(chunks);
  expect(partialReply(deltas.slice(0, 2).join(''))).toBe('海边的');
});
