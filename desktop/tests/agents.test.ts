import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { extractJson } from '../server/agents/json';
import { chatAgent, getAgent, runCommand } from '../server/agents/registry';
import { ClaudeAdapter } from '../server/agents/claude';
import { CodexAdapter } from '../server/agents/codex';
import { BpAdapter } from '../server/agents/bp';

test('claude argv', () => {
  expect(getAgent({ agent: 'claude' }).command({ cwd: '/w', prompt: 'p', model: 'm' })).toEqual(
    ['claude', '-p', 'p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
      '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', 'Read,Write,Edit,Bash,Glob,Grep', '--model', 'm']);
  const claude = new ClaudeAdapter();
  const opts = { cwd: '/w', prompt: 'p' };
  expect(claude.command(opts)).not.toContain('--allowedTools');
  expect(claude.command({ ...opts, allowCommands: true })).toEqual([...claude.command(opts),
    '--allowedTools', 'Bash(bun:*)', 'Bash(ls:*)', 'Bash(ffprobe:*)', 'Bash(ffmpeg:*)', 'Bash(mlx_whisper:*)', 'Bash(say:*)', 'Bash(uvx edge-tts:*)', 'Bash(swift:*)', 'Bash(magick:*)']);
});

test('codex argv', () => {
  expect(getAgent({ agent: 'codex' }).command({ cwd: '/w', prompt: 'p', model: 'm' })).toEqual(
    ['codex', 'exec', '--json', '--ignore-user-config', '--ephemeral', '--disable', 'apps', '--disable', 'plugins', '-s', 'workspace-write', '--skip-git-repo-check', '-C', '/w', '-m', 'm', 'p']);
});

test('codex separates review prompt from images', () => {
  const codex = new CodexAdapter();
  const prompt = '@10.10秒·右侧 放大红圈里的「辰」字';
  expect(codex.command({ cwd: '/w', prompt, images: ['/w/region.jpg'] }).slice(-4))
    .toEqual(['--image', '/w/region.jpg', '--', prompt]);
  expect(codex.command({ cwd: '/w', prompt, images: ['/w/a.jpg', '/w/b.jpg'], model: 'm' }).slice(-8))
    .toEqual(['-m', 'm', '--image', '/w/a.jpg', '--image', '/w/b.jpg', '--', prompt]);
});

test('bp argv', () => {
  expect(getAgent({ agent: 'bp' }).command({ cwd: '/w', prompt: 'p', model: 'm' })).toEqual(
    ['bp', '-p', 'p', '--json', '--no-session', '--model', 'm']);
});

test('extractJson prefers fenced block', () => {
  expect(extractJson('x {"a":1} ```json\n{"b":2}\n```')).toEqual({ b: 2 });
});

test('extractJson balanced braces', () => {
  expect(extractJson('答：{"a":{"b":"}"}} 完')).toEqual({ a: { b: '}' } });
});

test('extractJson throws readable', () => {
  expect(() => extractJson('没有')).toThrow('可解析的 JSON');
});

test('runCommand timeout', async () => {
  await expect(runCommand(['sleep', '5'], '/tmp', 200)).rejects.toThrow('超过');
});

test('runCommand nonzero', async () => {
  const p = runCommand(['sh', '-c', 'echo bad >&2; exit 3'], '/tmp', 5000);
  await expect(p).rejects.toThrow('退出码 3');
  await expect(p).rejects.toThrow('bad');
});

const fake = ['bun', join(import.meta.dir, 'fixtures/fake-agent.ts')];
function withLines<T>(lines: object[], fn: () => Promise<T>): Promise<T> {
  fake[2] = JSON.stringify(lines);
  return fn();
}

test('claude parses stream result', async () => {
  const r = await withLines([{ type: 'system' }, { type: 'result', result: '完成' }],
    () => new ClaudeAdapter(fake).run({ cwd: '/tmp', prompt: 'x' }));
  expect(r.text).toBe('完成');
});

test('codex parses last agent message', async () => {
  const r = await withLines([
    { type: 'item.completed', item: { type: 'agent_message', text: '先看看' } },
    { type: 'item.completed', item: { type: 'agent_message', text: '好了' } },
    { type: 'turn.completed' }], () => new CodexAdapter(fake).run({ cwd: '/tmp', prompt: 'x' }));
  expect(r.text).toBe('好了');
});

test('bp parses last assistant message', async () => {
  const r = await withLines([
    { type: 'message_end', message: { role: 'assistant', parts: [{ type: 'text', text: '好' }, { type: 'text', text: '的' }] } },
    { type: 'agent_end' }], () => new BpAdapter(fake).run({ cwd: '/tmp', prompt: 'x' }));
  expect(r.text).toBe('好的');
});

import { agentStatus } from '../server/agents/registry';

test('agentStatus parses claude auth json', async () => {
  const s = await agentStatus('claude', async () => ({ code: 0, stdout: '{"loggedIn": false}', stderr: '' }));
  expect(s).toEqual({ loggedIn: false, loginHint: 'claude auth login' });
});

test('agentStatus codex logged in', async () => {
  const s = await agentStatus('codex', async () => ({ code: 0, stdout: 'Logged in using ChatGPT', stderr: '' }));
  expect(s.loggedIn).toBe(true);
});

test('agentStatus treats command failure as logged out', async () => {
  const s = await agentStatus('bp', async () => { throw new Error('bp 退出码 1'); });
  expect(s).toEqual({ loggedIn: false, loginHint: 'bp login opencode' });
});

test('agent CLI does not inherit fish or unrelated keys', async () => {
  const before = [process.env.FISH_API_KEY, process.env.UNRELATED_TEST_SECRET];
  process.env.FISH_API_KEY = process.env.UNRELATED_TEST_SECRET = 'sentinel';
  try {
    const adapter = new CodexAdapter(['bun', '-e', `console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message',
      text:String(!!process.env.PATH && !process.env.FISH_API_KEY && !process.env.UNRELATED_TEST_SECRET)}}))`, '--']);
    expect((await adapter.run({ cwd: '/tmp', prompt: 'test' })).text).toBe('true');
  } finally {
    ['FISH_API_KEY', 'UNRELATED_TEST_SECRET'].forEach((k, i) => {
      if (before[i] == null) delete process.env[k]; else process.env[k] = before[i];
    });
  }
});

test('negative codex login status is not a usable agent', async () => {
  expect((await agentStatus('codex', async () => ({ code: 0, stdout: 'Not logged in', stderr: '' }))).loggedIn).toBe(false);
});

test('bp runs with an isolated config directory instead of inheriting home MCP', async () => {
  const adapter = new BpAdapter(['bun','-e', `console.log(JSON.stringify({type:'message_end',
    message:{role:'assistant',parts:[{type:'text',text:[process.env.HOME,process.env.BP_HOME,process.env.XDG_CONFIG_HOME].join('|')}]}}))`, '--']);
  const { text } = await adapter.run({ cwd:'/tmp', prompt:'test' });
  const [home, bp, config] = text.split('|');
  expect(home).not.toBe(process.env.HOME);
  expect(home).toContain('shizhen-bp-');
  expect([bp, config]).toEqual([home, home]);
});

test('chat turns stream with Claude even when production uses Codex', () => {
  expect(chatAgent({ agent: 'codex', model: 'gpt-6.3-astra' })).toEqual({ agent: 'claude', model: 'claude-sonnet-5-5' });
  expect(chatAgent({ agent: 'claude', model: 'claude-opus-5-5' })).toEqual({ agent: 'claude', model: 'claude-opus-5-5' });
});
