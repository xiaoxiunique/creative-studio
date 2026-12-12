import { join } from 'node:path';

/** 12s 640x360 test video with a sine tone, plus a png. */
export async function makeFixtures(dir: string): Promise<{ take: string; image: string }> {
  const take = join(dir, 'take.mp4');
  const image = join(dir, 'image.png');
  const run = (args: string[]) => {
    const r = Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', ...args]);
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  run(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=12', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', take]);
  run(['-f', 'lavfi', '-i', 'testsrc=size=800x600', '-frames:v', '1', image]);
  return { take, image };
}
