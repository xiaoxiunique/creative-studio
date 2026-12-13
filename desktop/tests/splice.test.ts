import { beforeEach, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../server/agents/run';
import { startServer } from '../server/http/app';
import { workDir } from '../server/paths';
import { waitForJob } from '../server/production/jobs';
import { selectedShots } from '../server/production/splice';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import type { Version, Work } from '../server/types';
import { freshHome } from './helpers';

beforeEach(() => { freshHome(); });

function fixture(): Work {
  const id = 'wrk_splice';
  const dir = workDir(id);
  mkdirSync(dir, { recursive: true });
  const by = { agent: 'codex' as const };
  const versions: Version[] = [1, 2].map(n => ({
    n, video: join(dir, 'v' + n + '.mp4'), by, createdAt: '', parent: n === 1 ? null : 1, note: '', changedSegmentIds: [],
    edit: { segments: [0, 1, 2].map(i => ({ src: { start: i * .5, end: (i + 1) * .5 },
      id: 'shot-' + (i + 1), caption: 'v' + n + '-' + i, by, overlays: [] })) },
  }));
  return { id, versions, projectId: createProject({ name: '拼版', type: 'general' }).id, topicId: null, title: '测试',
    currentVersion: 2, createdAt: '', comments: [], script: '', takeFile: null, transcript: null };
}

test('only continuous shots from this work can be spliced, against the expected current version', () => {
  const w = fixture();
  w.versions.forEach(v => writeFileSync(v.video!, ''));
  const pick = (picks: number[], versionN = 2) => selectedShots(w, { versionN, picks });
  expect(pick([1, 1, 2]).sources.map(v => v.n)).toEqual([1, 1, 2]);
  expect(() => pick([1, 2])).toThrow();
  expect(() => pick([3, 1, 2])).toThrow();
  expect(() => pick([1, 1, 2], 1)).toThrow();
  expect(() => pick([1, 1, 1])).toThrow();
  w.versions[0].edit.segments[1].src.start = .6;
  expect(() => pick([1, 1, 2])).toThrow();
  w.versions[0].edit.segments[1].src.start = .5;
  w.versions[0].edit.segments[0].id = 'sentence-1';
  expect(() => pick([1, 1, 2])).toThrow();
});

test.skipIf(!process.env.TEST_MOTION)('red/red/blue: AV boundaries, audio seam, lineage and comparison survive the API round trip', async () => {
  const w = fixture();
  const run = async (...args: string[]) => (await runCommand(args, workDir(w.id), 15000)).stdout;
  for (const v of w.versions) {
    await run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=' + (v.n === 1 ? 'red' : 'blue') + ':s=320x180:r=30:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=' + v.n * 440 + ':duration=1.5:sample_rate=48000',
      '-c:v', 'libx264', '-c:a', 'aac', v.video!);
  }
  stores.works.put(w);
  const server = startServer({ port: 0 });
  try {
    const r = await fetch(server.url + '/api/works/' + w.id + '/splice', { method: 'POST',
      headers: { Authorization: 'Bearer ' + server.token }, body: JSON.stringify({ versionN: 2, picks: [1, 1, 2] }) });
    expect(r.ok).toBe(true);
    const job = await waitForJob((await r.json()).id);
    expect(job.error).toBeUndefined();
    const result = stores.works.get(w.id)!;
    expect(result.currentVersion).toBe(3);
    const v = result.versions[2];
    expect(v.parent).toBe(2);
    expect(v.pickedFrom).toEqual([1, 1, 2]);
    expect(v.edit.segments.map(s => s.caption)).toEqual(['v1-0', 'v1-1', 'v2-2']);
    expect(v.edit.segments.map(s => s.src.end)).toEqual([.5, 1, 1.5]);
    expect(v.frameChecked).toBe(true);
    // The fade-in changes audio at the beginning of shot 3 too.
    expect(v.changedSegmentIds).toEqual(['shot-1', 'shot-2', 'shot-3']);
    const probe = await run('ffprobe', '-v', 'error', '-show_entries', 'stream=duration', '-of', 'json', v.video!);
    expect(JSON.parse(probe).streams.map((s: { duration: string }) => Number(s.duration))).toEqual([1.5, 1.5]);
    const audio = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', v.video!, '-ac', '1', '-ar', '48000', '-f', 'f32le', '-']).stdout;
    const pcm = new Float32Array(audio.buffer, audio.byteOffset, audio.byteLength / 4);
    const peak = (i: number) => Math.max(...pcm.slice(i - 48, i + 48).map(Math.abs));
    expect(peak(24000)).toBeGreaterThan(.08);
    expect(peak(48000)).toBeLessThan(.035);
    expect(peak(60000)).toBeGreaterThan(.08);
  } finally { server.stop(); }
}, 30000);
