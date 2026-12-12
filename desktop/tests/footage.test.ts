import { beforeEach, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { database } from '../server/db';
import { startServer } from '../server/http/app';
import { materialPath, saveMaterialFile, saveMaterialText } from '../server/materials';
import { findFootage } from '../server/media/footage';
import { dataFile } from '../server/paths';
import { createProject } from '../server/projects';
import { resetStoresForTest, stores } from '../server/store';
import { freshHome } from './helpers';

beforeEach(freshHome);
function setup() {
  const projectId = createProject({ name: '测试', type: 'personal-ip' }).id;
  return stores.works.put({ id: 'wrk_index', projectId, title: '怎么查看会话监控', script: '打开会话监控，先看会话列表。',
    topicId: null, takeFile: null, currentVersion: null, versions: [], comments: [], createdAt: '', transcript: null });
}

test('notes are quoted, scoped, and never substituted for footage; stale scripts are rejected', async () => {
  const work = setup();
  const note = (projectId: string, text: string) => saveMaterialText({ projectId, kind: 'note', text, capturedAt: '', clientId: text }).material;
  note('another', work.script);
  const own = note(work.projectId, '我把会话列表放在首页。还需要说明原因。');
  const srv = startServer({ port: 0, hostname: '127.0.0.1' });
  try {
    const request = (script: string, query = '') => fetch(srv.url + '/api/works/wrk_index/footage', {
      method: 'POST', headers: { Authorization: 'Bearer ' + srv.token }, body: JSON.stringify({ script, query }),
    });
    expect((await request('outdated')).status).toBe(409);
    expect((await request(work.script, 'a'.repeat(201))).status).toBe(400);
    expect(await (await request(work.script)).json()).toEqual({
      note: { materialId: own.id, evidence: '我把会话列表放在首页' }, matches: [], skipped: 0, scanned: 0,
    });
    expect((await findFootage(work, '一个可以打开的商品')).note).toBeUndefined();
    expect(stores.jobs.all()).toHaveLength(0);
  } finally { srv.stop(); }
});

test('weak matches from different lines do not add up to a recommendation; manual lookup still works', async () => {
  const work = { ...setup(), script: '账号被封了，也能备份笔记。' };
  saveMaterialText({ projectId: work.projectId, kind: 'note', text: '切换账号。备份系统。', capturedAt: '', clientId: 'weak' });
  expect((await findFootage(work)).note).toBeUndefined();
  expect((await findFootage(work, '账号')).note?.evidence).toBe('切换账号');
  expect((await findFootage(work, '备份笔记')).note).toBeUndefined();
});

test.skipIf(process.platform !== 'darwin' || !process.env.TEST_MOTION)('Vision finds the right recording time, skips unrelated files, refreshes after replacement', async () => {
  const work = setup();
  const asset = (name: string) => join(import.meta.dir, '../../spikes/d-unified/assets', name);
  const first = asset('opc-store-1.jpg'), second = asset('opc-store-2.jpg');
  const video = dataFile('demo.mp4');
  const ff = Bun.spawnSync(['ffmpeg', '-v', 'error', '-loop', '1', '-t', '6', '-i', first, '-loop', '1', '-t', '4', '-i', second,
    '-filter_complex', '[0:v]scale=720:1560,setsar=1[a];[1:v]scale=720:1560,setsar=1[b];[a][b]concat=n=2:v=1:a=0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video]);
  expect(ff.exitCode).toBe(0);
  const add = async (filename: string, projectId = work.projectId) => (await saveMaterialFile({
    projectId, kind: filename === video ? 'video' : 'screenshot', bytes: readFileSync(filename),
    capturedAt: '', clientId: projectId + filename, filename,
  })).material;
  const recording = await add(video);
  const image = await add(second);
  const other = await add(asset('opc-logo.png'));
  await add(first);
  await add(second, 'other');
  const lookup = () => findFootage(work, '会话监控');
  const [a, b] = await Promise.all([lookup(), lookup()]);
  expect(a).toEqual(b);
  expect(a.scanned).toBe(4);
  expect(a.matches.map(m => m.clip.materialId).sort()).toEqual([recording.id, image.id].sort());
  const hit = a.matches.find(m => m.clip.materialId === recording.id)!;
  expect(hit.evidence).toContain('会话监控');
  expect(hit.time).toBeGreaterThanOrEqual(6);
  expect(hit.clip.start).toBeGreaterThan(0);
  expect(hit.clip.start).toBeLessThan(hit.time);
  expect(hit.clip.end).toBeGreaterThan(hit.time);
  expect(hit.clip.end).toBeLessThanOrEqual(10);
  const db = database();
  expect(db.query('select count(*) as n from material_scans').get()).toEqual({ n: 4 });
  db.exec("CREATE TRIGGER no_rescan BEFORE INSERT ON material_scans BEGIN SELECT RAISE(ABORT,'rescanned'); END;");
  resetStoresForTest();
  expect(await lookup()).toEqual(a);
  expect((await findFootage(work, '户型朝向')).matches).toEqual([]);
  database().exec('DROP TRIGGER no_rescan');
  writeFileSync(materialPath(image), readFileSync(materialPath(other)));
  rmSync(materialPath(recording));
  const updated = await lookup();
  expect(updated.skipped).toBe(1);
  expect(updated.matches).toHaveLength(0);
  stores.materials.remove(image.id);
  expect(database().query('select count(*) as n from material_scans').get()).toEqual({ n: 3 });
}, 60000);

test.skipIf(process.platform !== 'darwin' || !process.env.TEST_MOTION)('a text-free computer is matched to its sentence by local vision, not by filename', async () => {
  const work = { ...setup(), script: '我先出去走走。离开电脑后，任务仍在运行。' };
  const bytes = Bun.spawnSync(['swift', '-e', `
    import AppKit
    let image = NSImage(size: NSSize(width: 512, height: 512))
    image.lockFocus()
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: 512, height: 512).fill()
    ("💻" as NSString).draw(at: NSPoint(x: 25, y: 0), withAttributes: [.font: NSFont.systemFont(ofSize: 410)])
    image.unlockFocus()
    let bitmap = NSBitmapImageRep(cgImage: image.cgImage(forProposedRect: nil, context: nil, hints: nil)!)
    FileHandle.standardOutput.write(bitmap.representation(using: .png, properties: [:])!)
  `]).stdout;
  const { material } = await saveMaterialFile({ projectId: work.projectId, kind: 'photo', bytes,
    filename: 'untitled.png', capturedAt: '', clientId: 'sample' });
  const result = await findFootage(work);
  expect(result.matches[0]).toMatchObject({ visual: true, sentence: 1, evidence: '电脑', clip: { materialId: material.id } });
  expect((await findFootage(work, '咖啡')).matches).toHaveLength(0);
}, 30000);
