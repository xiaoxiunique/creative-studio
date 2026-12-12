import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { runCommand } from '../agents/run';
import { grades, stylePlate } from './style';
import type { Edit } from '../types';

const FONT = process.env.SHIZHEN_FONT || '/System/Library/Fonts/Hiragino Sans GB.ttc';
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic']);
const LONG = 30 * 60 * 1000;

export async function probeDuration(path: string): Promise<number> {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], tmpdir(), 60000);
  return Number(stdout.trim());
}

export async function probeSize(path: string): Promise<{ w: number; h: number }> {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path], tmpdir(), 60000);
  const [w, h] = stdout.trim().split(',').map(Number);
  return { w, h };
}

async function hasAudio(path: string): Promise<boolean> {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', path], tmpdir(), 60000);
  return stdout.trim().length > 0;
}

/** White text with a black outline on transparent background, via ImageMagick (brew ffmpeg has no libass/drawtext). */
async function captionImage(text: string, width: number, out: string): Promise<void> {
  const txt = `${out}.txt`;
  writeFileSync(txt, text);
  const layer = (fill: string, stroke: string[]) =>
    ['(', '-background', 'none', '-font', FONT, '-pointsize', '64', '-size', `${width}x`, '-gravity', 'center', '-fill', fill, ...stroke, `caption:@${txt}`, ')'];
  await runCommand(['magick', ...layer('black', ['-stroke', 'black', '-strokewidth', '10']), ...layer('white', ['-stroke', 'none']),
    '-gravity', 'center', '-composite', out], tmpdir(), 60000);
}

interface RenderInput {
  title?: string; narrated?: boolean; previewIndex?: number; clipIndex?: number;
  edit: Edit; takePath: string; signal?: AbortSignal; materials: Map<string, string>; outPath: string; size?: { w: number; h: number };
}

export async function renderEdit(input: RenderInput): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'shizhen-render-'));
  try { await render(input, tmp); } finally { rmSync(tmp, { recursive: true, force: true }); }
}

async function render(input: RenderInput, tmp: string) {
  const { w: W, h: H } = input.size ?? { w: 1080, h: 1920 };
  const { style, segments } = input.edit;
  const preview = input.previewIndex !== undefined;
  const only = input.previewIndex ?? input.clipIndex;
  const args: string[] = ['-y', '-loglevel', 'error', '-i', input.takePath];
  const filters: string[] = [];
  let nextInput = 1;
  const audio = !preview && await hasAudio(input.takePath);
  const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;

  for (const [i, s] of segments.entries()) {
    if (only !== undefined && i !== only) continue;
    const len = s.src.end - s.src.start;
    let cur = `b${i}_0`;
    filters.push(`[0:v]trim=start=${s.src.start}:end=${s.src.end},setpts=PTS-STARTPTS,fps=30,${fit}[${cur}]`);
    if (style && input.narrated) {
      // The original title was burned into narration.mp4. Never stack two titles.
      filters.push(`[${cur}]drawbox=color=0x${style.background.slice(1)}:t=fill[blank${i}]`);
      cur = 'blank' + i;
    }
    for (const [j, o] of s.overlays.entries()) {
      const path = input.materials.get(o.materialId);
      if (!path) throw new Error(`渲染缺少素材文件：${o.materialId}`);
      const k = nextInput++;
      if (IMAGE_EXT.has(extname(path).toLowerCase())) args.push('-loop', '1', '-t', String(len), '-i', path);
      else args.push('-t', String(len), '-i', path);
      const ov = `o${i}_${j}`, out = `b${i}_${j + 1}`;
      if (o.layout === 'full') {
        filters.push(`[${k}:v]setpts=PTS-STARTPTS+${o.from}/TB,${fit}[${ov}]`);
        filters.push(`[${cur}][${ov}]overlay=0:0:enable='between(t,${o.from},${o.to})':eof_action=pass[${out}]`);
      } else {
        filters.push(`[${k}:v]setpts=PTS-STARTPTS+${o.from}/TB,scale=${Math.round(W * 0.4 / 2) * 2}:-2,setsar=1[${ov}]`);
        filters.push(`[${cur}][${ov}]overlay=W-w-48:160:enable='between(t,${o.from},${o.to})':eof_action=pass[${out}]`);
      }
      cur = out;
    }
    if (style) {
      const png = join(tmp, 'frame' + i + '.png');
      const slide = !!input.narrated && !s.overlays.length;
      await stylePlate(style, input.title ?? '', s.caption.trim(), slide, i, segments.length, png);
      const k = nextInput++;
      args.push('-i', png);
      filters.push(`[${cur}]${grades[style.grade]}[grade${i}]`);
      filters.push(`[${k}:v]scale=${W}:${H}[plate${i}]`);
      filters.push(`[grade${i}][plate${i}]overlay=0:0:eof_action=repeat[v${i}]`);
    } else if (s.caption.trim()) {
      const png = join(tmp, `cap${i}.png`);
      await captionImage(s.caption.trim(), W - 120, png);
      const k = nextInput++;
      args.push('-loop', '1', '-t', String(len), '-i', png);
      filters.push(`[${cur}][${k}:v]overlay=(W-w)/2:H-h-260:eof_action=pass[v${i}]`);
    } else {
      filters.push(`[${cur}]null[v${i}]`);
    }
    if (preview) {
      await runCommand(['ffmpeg', ...args, '-filter_complex', filters.join(';'), '-map', `[v${i}]`,
        '-frames:v', '1', '-q:v', '3', input.outPath], tmp, 60000);
      return;
    }
    filters.push(audio
      ? `[0:a]atrim=start=${s.src.start}:end=${s.src.end},asetpts=PTS-STARTPTS[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${len}[a${i}]`);
  }
  // Keep original indices above so styles number the preview exactly like the final film.
  const indices = only === undefined ? segments.map((_, i) => i) : [only];
  filters.push(`${indices.map(i => `[v${i}][a${i}]`).join('')}concat=n=${indices.length}:v=1:a=1[vout][aout]`);
  const script = join(tmp, 'filter.txt');
  writeFileSync(script, filters.join(';\n'));
  args.push('-filter_complex_script', script, '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', input.outPath);
  await runCommand(['ffmpeg', ...args], tmp, LONG, undefined, input.signal);
}
