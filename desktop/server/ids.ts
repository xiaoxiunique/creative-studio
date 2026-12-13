import { randomBytes } from 'node:crypto';

export type IdPrefix = 'prj' | 'cnv' | 'mat' | 'top' | 'wrk' | 'seg' | 'cmt' | 'rep' | 'job' | 'acc' | 'pub';

export function newId(prefix: IdPrefix): string {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  const bytes = randomBytes(12);
  let s = '';
  for (const b of bytes) s += chars[b % 36];
  return `${prefix}_${s}`;
}
