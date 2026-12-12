import { lstatSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { materialPath, versionLinks } from './materials';
import { segmentOffsets } from './media/edit';
import { coverPath } from './media/cover';
import { assetTarget } from './production/assetEdit';
import { macVoices } from './production/narrate';
import { versionTake } from './production/produce';
import { workDir } from './paths';
import { stores } from './store';
import type { Asset, AssetCue, AssetGroup, MaterialKind, Version, Work } from './types';

const names: Record<MaterialKind, string> = {
  photo: '照片', screenshot: '截图', video: '视频', voice: '语音', note: '文字', link: '链接',
};
const available = (path: string | null) => !!path && !!lstatSync(path, { throwIfNoEntry: false })?.isFile();

export function takePath(w: Work, v: Version) {
  if (v.motion || !w.takeFile) return;
  const take = versionTake(w, v.dub);
  const name = basename(take);
  if (!/^(narration(-v\d+)?\.mp4|take\.[a-z0-9]+)$/.test(name)) return;
  const path = resolve(workDir(w.id), name);
  if (resolve(take) === path && available(path)) return path;
}

export { coverPath };

function sources(w: Work, v: Version, ideas: string[]) {
  const refs = new Map<string, { labels: Set<string>; cues: AssetCue[] }>();
  for (const id of ideas) refs.set(id, { labels: new Set(['选题参考']), cues: [] });
  for (const { materialId, role, position, overlayIndex } of versionLinks(v)) {
    const ref = refs.get(materialId) ?? { labels: new Set<string>(), cues: [] as AssetCue[] };
    if (position) {
      const segment = v.edit.segments.find(s => s.id === position.segmentId)!;
      ref.cues.push({ label: role, atSec: position.atSec, target: assetTarget(v, segment, overlayIndex) });
    }
    else ref.labels.add(role);
    refs.set(materialId, ref);
  }
  return Array.from(refs, ([id, ref], index): Asset => {
    const m = stores.materials.get(id);
    const source = m?.projectId === w.projectId ? m : undefined;
    const title = (source ? names[source.kind] : '素材') + ' ' + (index + 1);
    const text = [...ref.labels, source?.text].filter(Boolean).join('\n');
    const missing = source?.file ? !available(materialPath(source)) : !source?.text;
    const kind = !source?.file ? 'text' : source.kind === 'video' ? 'video' : source.kind === 'voice' ? 'audio' : 'image';
    return { title, kind, text, cues: ref.cues, missing, materialId: source?.id,
      url: !missing && source?.file ? '/api/materials/' + id + '/file' : undefined };
  });
}

// Read the saved edit, not the latest render directory: older versions retain their own references.
export function versionAssets(w: Work, v: Version, copy?: { title: string; body: string; tags: string[] }): AssetGroup[] {
  const base = '/api/works/' + w.id + '/versions/' + v.n;
  const topic = w.topicId ? stores.topics.get(w.topicId) : undefined;
  const idea = topic?.projectId === w.projectId ? topic : undefined;
  const originals = sources(w, v, idea?.materialIds ?? []);
  const offsets = segmentOffsets(v.edit);
  const cues = v.edit.segments.map((s, i) => ({
    target: assetTarget(v, s), label: s.caption || '第 ' + (i + 1) + ' 段', atSec: offsets[i], detail: v.motion?.visuals[i],
    // A frame exactly on a cut can still show the previous subtitle after encoding.
    previewSec: i === 0 ? 0 : offsets[i] + Math.min(.15, (s.src.end - s.src.start) / 2),
  }));
  const writing: Asset[] = [
    { title: '分镜与字幕', kind: 'timeline', cues },
    { title: '原始脚本', kind: 'text', text: w.script },
  ];
  if (idea) writing.push({ title: '选题', kind: 'text', text: [idea.title, idea.why].filter(Boolean).join('\n') });
  if (v.motion?.concept) writing.push({ title: '创意构思', kind: 'text', text: v.motion.concept });
  const voices = macVoices.filter(x => x.id !== (v.motion?.voice ?? v.dub?.voice ?? 'mac')).map(({ id, title }) => ({ id, title }));
  const sound: Asset[] = [];
  if (w.takeFile && !v.motion) {
    const narration = basename(w.takeFile) === 'narration.mp4';
    const target = narration ? sound : originals;
    target.unshift({ kind: narration ? 'audio' : 'video', title: narration ? v.dub ? 'Mac 新配音' : 'Mac 原始配音' : '口播原片',
      text: narration ? v.dub?.title ?? macVoices[0].title : undefined,
      voices: narration && w.transcript?.length ? voices : undefined,
      url: base + '/take', missing: !takePath(w, v) });
  }
  const video = { url: base + '/video', missing: !available(v.video) };
  if (v.motion) sound.push({ title: '成片混音', kind: 'audio', voices, ...video,
    text: (v.motion.voiceTitle || (v.motion.voice === 'none' ? '无旁白' : '配音')) + ' · 来自成片，未分轨' });
  const output: Asset[] = [{ title: v.motion?.draft ? '小样' : '成片', kind: 'video', ...video }];
  if (available(coverPath(w.id, v.n))) output.push({ title: '封面', kind: 'image', url: base + '/cover' });
  if (copy) output.push({ title: '发布文案', kind: 'text', text: [copy.title, copy.body, copy.tags.map(tag => '#' + tag).join(' ')].join('\n\n') });
  return [
    { title: '脚本与画面', items: writing }, { title: '原始素材', items: originals },
    { title: '声音', items: sound }, { title: '导出', items: output },
  ].filter(group => group.items.length);
}
