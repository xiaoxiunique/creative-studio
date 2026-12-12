import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function ensure(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function home(): string {
  return ensure(process.env.SHIZHEN_HOME || join(homedir(), 'Library', 'Application Support', 'Shizhen'));
}
export const dataFile = (name: string) => join(home(), name);
export const projectDir = (projectId: string) => ensure(join(home(), 'projects', projectId));
export const workDir = (workId: string) => ensure(join(home(), 'works', workId));
export const materialDir = () => ensure(join(home(), 'materials'));
