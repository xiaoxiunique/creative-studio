import { expect, test } from 'bun:test';
import { filmOptions } from '../server/filmFormat';
import { voiceDefaults, withVoiceFallback, availableVoices } from '../server/production/voices';

test('Fish defaults depend on configuration, and chat preserves explicitly selected voices', () => {
  expect(voiceDefaults('configured').defaultVoice).toBe('podcast');
  expect(voiceDefaults('').defaultVoice).toBe('xiaoxiao');
  expect(voiceDefaults('').notice).toContain('未配置');
  const catalog = { ...voiceDefaults(), voices: availableVoices };
  expect(filmOptions({}).voice).toBe(catalog.defaultVoice);
  expect(catalog.voices.filter(v => v.summary === 'Fish Audio')).toHaveLength(7);
  expect(catalog.voices.map(v => v.id)).toEqual(expect.arrayContaining(['podcast', 'xiaoxiao', 'yunxi', 'mac', 'none']));
  expect(JSON.stringify(catalog)).not.toContain('spec');
  for (const v of catalog.voices) expect(filmOptions({ voice: v.id }).voice).toBe(v.id);
});

test('Fish failure replaces the entire voice track once, without returning provider errors', async () => {
  const calls: string[] = [];
  const result = await withVoiceFallback('podcast', async id => {
    calls.push(id);
    if (id === 'podcast') throw Error('private provider error');
  }, new AbortController().signal, 'configured');
  expect(calls).toEqual(['podcast', 'xiaoxiao']);
  expect(result.id).toBe('xiaoxiao');
  expect(result.notice).toContain('请求失败');
  expect(JSON.stringify(result)).not.toContain('private');
});

test('missing Fish key skips Fish; cancellation never starts fallback', async () => {
  const calls: string[] = [];
  const controller = new AbortController();
  const result = await withVoiceFallback('jihe', async id => { calls.push(id); }, controller.signal, '');
  expect(calls).toEqual(['xiaoxiao']);
  expect(result.notice).toContain('未配置');
  await expect(withVoiceFallback('podcast', async id => {
    calls.push(id);
    controller.abort();
    throw Error('cancelled');
  }, controller.signal, 'configured')).rejects.toThrow();
  expect(calls).toEqual(['xiaoxiao', 'podcast']);
});
