import { existsSync, lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { database } from '../db';
import { home } from '../paths';
import { stores } from '../store';

function directory(path: string) {
  return existsSync(path) && lstatSync(path).isDirectory() && realpathSync(path) === path;
}

function bytes(path: string): number {
  return readdirSync(path, { withFileTypes: true }).reduce((sum, entry) => {
    const file = join(path, entry.name);
    if (entry.isDirectory()) return sum + bytes(file);
    return entry.isFile() ? sum + lstatSync(file).size : sum;
  }, 0);
}

// Never accept paths from the client. Only completed, idle render roots are eligible.
export function renderCache(clear = false) {
  const result = { bytes: 0, directories: 0 };
  const base = join(realpathSync(home()), 'works');
  if (!directory(base)) return result;
  const active = new Set(stores.jobs.active().map(j => j.workId));
  const roots = database().query<{ work_id: string; root: string }, []>(`
    SELECT DISTINCT work_id, json_extract(data, '$.motion.source') AS root FROM versions
    WHERE json_type(data, '$.motion.source') = 'text'
    AND NOT EXISTS (SELECT 1 FROM render_checkpoints r
      WHERE json_extract(r.data, '$.root') = json_extract(versions.data, '$.motion.source'))`).all();
  for (const { work_id, root } of roots) {
    if (active.has(work_id) || !/^wrk_[\w-]+$/.test(work_id) || !/^motion-[\w-]+$/.test(basename(root))) continue;
    if (root !== join(base, work_id, basename(root))) continue;
    const dir = join(root, 'projects/demo/film');
    if (!directory(dir) || existsSync(join(dir, '.building.pid'))) continue;
    const cache = join(dir, '.cache');
    const targets = [join(dir, 'prev')];
    if (directory(cache)) {
      for (const name of readdirSync(cache)) {
        if (/^(seg|v\d+)$/.test(name)) targets.push(join(cache, name));
      }
    }
    for (const path of targets) {
      if (!directory(path)) continue;
      result.bytes += bytes(path);
      result.directories++;
      if (clear) rmSync(path, { recursive: true });
    }
  }
  return result;
}
