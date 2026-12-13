import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './agents/registry';
import { coverPath, takePath, versionAssets } from './assets';
import { emit } from './events';
import { HttpError } from './http/router';
import { materialPath } from './materials';
import { frameTimes } from './media/render';
import { totalDuration } from './media/edit';
import { frameMention, reviewMentions, selectionMention, type Mention } from './reviewMentions';
import { stores, transaction } from './store';
import type { ConversationTurn, Version, Work } from './types';

type Copy = { title: string; body: string; tags: string[] };

export function mentionContext(projectId: string, ref: Mention): Mention {
  if (!ref.id.startsWith('material:')) return ref;
  const m = stores.materials.get(ref.id.slice('material:'.length));
  return m?.understanding && m.projectId === projectId ? { ...ref, detail: m.understanding } : ref;
}

export function resolveMentions(w: Work, v: Version, ids: string[], copy?: Copy) {
  if (!Array.isArray(ids) || ids.length > 6 || ids.some(id => typeof id !== 'string'))
    throw new HttpError(400, '每次最多引用 6 项');
  if (!ids.length) return [];
  const entries = reviewMentions(v, versionAssets(w, v, copy));
  return [...new Set(ids)].map(id => {
    const ms = /^frame:(\d+)$/.exec(id)?.[1];
    if (ms && Number(ms) < totalDuration(v.edit) * 1000) return frameMention(Number(ms));
    const entry = selectionMention(id, totalDuration(v.edit)) ?? entries.find(item => item.id === id);
    if (!entry) throw new HttpError(400, '引用不在当前作品版本中，请重新选择');
    return mentionContext(w.projectId, entry);
  });
}

export async function snapshot(w: Work, v: Version, ref: Mention, dir: string, i: number, sample = 0) {
  let path = v.video;
  let time = 0;
  if (ref.kind === 'shot') time = (ref.at! + ref.end!) / 2;
  else if (ref.kind === 'frame' || ref.kind === 'region' || ref.kind === 'range') {
    const pts = path ? await frameTimes(path) : [];
    const start = Math.max(0, pts.findLastIndex(t => t <= ref.at! + .0005));
    const last = ref.end ? Math.max(start, pts.findLastIndex(t => t < ref.end! - .0005)) : start;
    time = Math.max(0, (pts[start + Math.round((last - start) * sample / 2)] ?? ref.at!) - .001);
  }
  else if (ref.id === 'cover') path = coverPath(w.id, v.n);
  else if (ref.id === 'poster') time = (v.edit.segments[0].src.end - v.edit.segments[0].src.start) / 2;
  else if (ref.kind === 'material' && ref.id.startsWith('material:')) {
    const material = stores.materials.get(ref.id.slice('material:'.length));
    if (material?.understanding || !material?.file || !['photo', 'screenshot', 'video'].includes(material.kind)) return;
    path = materialPath(material);
  } else if (ref.kind === 'material') path = takePath(w, v) ?? null;
  else return;
  if (!path) throw new HttpError(409, '请重新选择可用的素材');
  const name = 'ref-' + (i + 1) + (sample ? '-' + sample : '') + '.jpg';
  const mark = ref.box ? 'drawbox=' + ref.box.map((n, j) => (j % 2 ? 'ih' : 'iw') + '*' + n / 1000).join(':') + ':orange:4,' : '';
  const scale = ref.id === 'poster' ? 'scale=540:720:force_original_aspect_ratio=increase,crop=540:720' : 'scale=960:960:force_original_aspect_ratio=decrease';
  await runCommand(['ffmpeg', '-y', '-v', 'error', '-protocol_whitelist', 'file', ...(time ? ['-ss', String(time)] : []),
    '-i', path, '-frames:v', '1', '-vf', mark + scale, '-q:v', '3', name], dir, 15000)
    .catch(() => { throw new HttpError(422, '无法读取 @' + ref.name + '，请换一个引用'); });
  if (!await Bun.file(join(dir, name)).exists()) throw new HttpError(422, '没有取到 @' + ref.name + ' 的画面');
  return name;
}

export function importReviews(w: Work, source: string, turns: ConversationTurn[]) {
  const fallback = source === 'thread' ? w.currentVersion : Number(source);
  if (typeof source !== 'string' || (source !== 'thread' && source !== String(fallback)) ||
      !w.versions.some(v => v.n === fallback) || !Array.isArray(turns) || turns.length > 40)
    throw new HttpError(400, '旧对话格式不正确');
  let added = 0;
  transaction(() => {
    turns.forEach((t, index) => {
      if (typeof t?.message !== 'string' || !t.message.trim() ||
          typeof t.reply !== 'string' || !t.reply.trim()) return;
      const version = w.versions.find(v => v.n === (t.versionN ?? fallback));
      if (!version) return;
      const turn: ConversationTurn = { versionN: version.n, message: t.message, reply: t.reply };
      if (typeof t.at === 'number' && t.at >= 0 && t.at <= totalDuration(version.edit) + 1) turn.at = t.at;
      if (t.shot && Number.isInteger(t.shot) && version.edit.segments[t.shot - 1]) turn.shot = t.shot;
      if (Array.isArray(t.mentions)) turn.mentions = t.mentions.slice(0, 6)
        .filter(m => typeof m?.name === 'string')
        .map(m => ({ name: m.name, at: Number.isFinite(m.at) ? m.at : undefined }));
      // Never revive an executable editing proposal from browser storage.
      added += stores.works.addTurn(w.id, turn, source + ':' + index);
    });
  });
  if (added) emit({ type: 'work', id: w.id });
  return { added };
}

function checkFrame(version: Version, frame: number) {
  const end = totalDuration(version.edit);
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= Math.round(end * 30))
    throw new HttpError(400, '请选择成片内的画面');
}

export async function referenceImage(version: Version, frame: number, signal: AbortSignal) {
  checkFrame(version, frame);
  if (!version.video || !existsSync(version.video)) throw new HttpError(404, '未找到参考成片');
  const tmp = mkdtempSync(join(tmpdir(), 'shizhen-frame-'));
  try {
    // Seek just before the frame timestamp to avoid rounding up to its neighbour.
    await runCommand(['ffmpeg', '-v', 'error', '-ss', String(Math.max(0, frame / 30 - .001)), '-i', version.video,
      '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '2', 'frame.jpg'], tmp, 15000, undefined, signal);
    if (!existsSync(join(tmp, 'frame.jpg'))) throw new HttpError(422, '未取到画面，请重新选择');
    return readFileSync(join(tmp, 'frame.jpg'));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
