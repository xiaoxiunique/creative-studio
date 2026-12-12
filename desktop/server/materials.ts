import { writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { emit } from './events';
import { newId } from './ids';
import { segmentOffsets } from './media/edit';
import { materialDir } from './paths';
import { stores } from './store';
import type { Material, MaterialKind, Usage } from './types';

const byClient = (clientId: string) => stores.materials.all().find((m) => m.clientId === clientId);

export async function saveMaterialFile(input: {
  bytes: Uint8Array; filename: string; kind: MaterialKind; projectId: string | null; capturedAt: string; clientId: string;
}): Promise<{ material: Material; created: boolean }> {
  const existing = byClient(input.clientId);
  if (existing) return { material: existing, created: false };
  const id = newId('mat');
  const file = `${id}${extname(input.filename).toLowerCase()}`;
  writeFileSync(join(materialDir(), file), input.bytes);
  return { material: store({ id, file, kind: input.kind, projectId: input.projectId, capturedAt: input.capturedAt, clientId: input.clientId }), created: true };
}

export function saveMaterialText(input: {
  kind: 'note' | 'link' | 'voice'; text: string; projectId: string | null; capturedAt: string; clientId: string;
}): { material: Material; created: boolean } {
  const existing = byClient(input.clientId);
  if (existing) return { material: existing, created: false };
  return { material: store({ id: newId('mat'), ...input }), created: true };
}

function store(m: Omit<Material, 'createdAt'>): Material {
  const material = stores.materials.put({ ...m, createdAt: new Date().toISOString() });
  emit({ type: 'material', id: material.id });
  return material;
}

export function listMaterials(projectId?: string): Material[] {
  return stores.materials.all()
    .filter((m) => !projectId || m.projectId === projectId)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
}

export const materialPath = (m: Material) => join(materialDir(), m.file ?? '');

export function materialUsages(materialId: string): Usage[] {
  const out: Usage[] = [];
  for (const w of stores.works.all()) {
    for (const v of w.versions) {
      const offs = segmentOffsets(v.edit);
      v.edit.segments.forEach((s, i) => s.overlays
        .filter((o) => o.materialId === materialId)
        .forEach((o) => out.push({ workId: w.id, versionN: v.n, segmentId: s.id, atSec: Math.round((offs[i] + o.from) * 1000) / 1000 })));
    }
  }
  return out;
}
