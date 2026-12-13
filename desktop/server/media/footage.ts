import { statSync } from 'node:fs';
import { materialPath } from '../materials';
import type { Material } from '../types';

export function fingerprint(item: Material) {
  const s = statSync(materialPath(item), { bigint: true, throwIfNoEntry: false });
  return s?.isFile() ? ['vision2', item.kind, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') : '';
}
