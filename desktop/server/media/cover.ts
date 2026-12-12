import { tmpdir } from 'node:os';
import { runCommand } from '../agents/run';

export async function extractCover(videoPath: string, atSec: number, outPath: string): Promise<void> {
  await runCommand(['ffmpeg', '-y', '-loglevel', 'error', '-ss', String(atSec), '-i', videoPath, '-frames:v', '1',
    '-vf', 'scale=1080:1440:force_original_aspect_ratio=increase,crop=1080:1440', '-q:v', '3', outPath], tmpdir(), 60000);
}
