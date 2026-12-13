import { rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { emit } from './events';
import { newId } from './ids';
import { sharedUrl } from './materialLinks';
import { segmentOffsets } from './media/edit';
import { materialDir } from './paths';
import { stores } from './store';
import type { Material, MaterialKind, Usage, Version } from './types';

export async function saveMaterialFile(input: {
  bytes: Uint8Array; filename: string; kind: MaterialKind; projectId: string | null; capturedAt: string; clientId: string;
}): Promise<{ material: Material; created: boolean }> {
  const existing = stores.materials.byClient(input.clientId);
  if (existing) return { material: existing, created: false };
  const id = newId('mat');
  const file = `${id}${extname(input.filename).toLowerCase()}`;
  const path = join(materialDir(), file);
  writeFileSync(path, input.bytes, { flag: 'wx' });
  try {
    return { material: store({ id, file, filename: basename(input.filename), kind: input.kind, projectId: input.projectId, capturedAt: input.capturedAt, clientId: input.clientId, stage: 'pending' }), created: true };
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  }
}

export function saveMaterialText(input: {
  kind: 'note' | 'link' | 'voice'; text: string; projectId: string | null; capturedAt: string; clientId: string;
}): { material: Material; created: boolean } {
  const existing = stores.materials.byClient(input.clientId);
  if (existing) return { material: existing, created: false };
  const kind = input.kind === 'note' && sharedUrl(input.text) ? 'link' : input.kind;
  return { material: store({ id: newId('mat'), ...input, kind, stage: 'pending' }), created: true };
}

function store(m: Omit<Material, 'createdAt'>): Material {
  const material = stores.materials.put({ ...m, createdAt: new Date().toISOString() });
  emit({ type: 'material', id: material.id });
  return material;
}

export function listMaterials(projectId?: string): Material[] {
  return stores.materials.forProject(projectId)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
}

export const materialPath = (m: Material) => join(materialDir(), m.file ?? '');

export function versionLinks(v: Version) {
  const offsets = segmentOffsets(v.edit);
  const links: { materialId: string; role: string; overlayIndex?: number; position?: { segmentId: string; atSec: number } }[] = [];
  for (const materialId of v.materialIds ?? []) links.push({ materialId, role: '创作素材' });
  for (const materialId of new Set(v.motion?.images)) links.push({ materialId, role: '视觉参考' });
  v.edit.segments.forEach((s, i) => {
    const at = (from = 0) => ({ segmentId: s.id, atSec: Math.round((offsets[i] + from) * 1000) / 1000 });
    if (s.original) {
      const { materialId, sentence, kind, start, end } = s.original;
      const source = kind === 'video' ? ' · 原片 ' + start + '–' + end + ' 秒' : '';
      links.push({ materialId, role: (sentence == null ? '片头' : '正文插入') + source, position: at() });
    }
    for (const [overlayIndex, o] of s.overlays.entries()) {
      links.push({ overlayIndex, materialId: o.materialId, role: o.layout === 'pip' ? '画中画' : '全屏画面', position: at(o.from) });
    }
  });
  return links;
}

export function materialUsages(materialId: string): Usage[] {
  const out: Usage[] = [];
  for (const w of stores.works.all()) {
    for (const t of stores.works.conversation(w.id)) {
      if (t.versionN && t.discussion && t.materialIds?.includes(materialId))
        out.push({ workId: w.id, versionN: t.versionN, reference: true });
    }
    for (const v of w.versions) {
      for (const link of versionLinks(v)) {
        if (link.materialId !== materialId) continue;
        const ref = { workId: w.id, versionN: v.n };
        out.push(link.position ? { ...ref, ...link.position } : { ...ref, reference: true });
      }
    }
  }
  return out;
}
