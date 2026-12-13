import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import { database } from '../db';
import { materialPath } from '../materials';
import { stores } from '../store';
import type { Material, MaterialScan } from '../types';

const VISUAL_KINDS = new Set(['photo', 'screenshot', 'video']);

export function fingerprint(item: Material) {
  if (!item.file) return '';
  const s = statSync(materialPath(item), { bigint: true, throwIfNoEntry: false });
  return s?.isFile() ? ['vision2', item.kind, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') : '';
}

export function cachedScan(item: Material): MaterialScan | undefined {
  const key = fingerprint(item);
  if (!key) return undefined;
  const row = database().query<{ data: string }, [string, string]>(
    'SELECT data FROM material_scans WHERE material_id=? AND fingerprint=?'
  ).get(item.id, key);
  if (!row) return undefined;
  try {
    return JSON.parse(row.data) as MaterialScan;
  } catch {
    return undefined;
  }
}

export function saveScan(materialId: string, key: string, scan: MaterialScan): void {
  database().query('INSERT OR REPLACE INTO material_scans(material_id, fingerprint, data) VALUES (?, ?, ?)')
    .run(materialId, key, JSON.stringify(scan));
}

export type VisionScanner = (kind: 'image' | 'video', filePath: string) => Promise<MaterialScan | null>;

async function runSwiftVision(kind: 'image' | 'video', filePath: string): Promise<MaterialScan | null> {
  const script = join(import.meta.dir, 'readFrames.swift');
  const out = await runCommand(['swift', script, kind, filePath], import.meta.dir, 120_000);
  const parsed = JSON.parse(out.stdout || '[]') as (MaterialScan | null)[];
  return parsed[0] ?? null;
}

export async function scanMaterial(
  materialId: string,
  scanner: VisionScanner = runSwiftVision,
): Promise<MaterialScan | undefined> {
  const item = stores.materials.get(materialId);
  if (!item || !item.file || !VISUAL_KINDS.has(item.kind)) return undefined;
  const path = materialPath(item);
  if (!existsSync(path)) return undefined;
  const key = fingerprint(item);
  if (!key) return undefined;
  const existing = cachedScan(item);
  if (existing) return existing;
  const result = await scanner(item.kind === 'video' ? 'video' : 'image', path);
  if (!result) return undefined;
  saveScan(item.id, key, result);
  return result;
}
