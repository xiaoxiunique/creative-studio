import { coverFilter } from '../coverSize';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import { workDir } from '../paths';

export const coverPath = (id: string, n: number) => join(workDir(id), 'cover-v' + n + '.jpg');

export async function extractCover(videoPath: string, atSec: number, outPath: string, size = { width: 1080, height: 1440 }): Promise<void> {
  await runCommand(['ffmpeg', '-y', '-loglevel', 'error', '-ss', String(atSec), '-i', videoPath, '-frames:v', '1',
    '-vf', coverFilter(size), '-q:v', '3', outPath], tmpdir(), 60000);
}
