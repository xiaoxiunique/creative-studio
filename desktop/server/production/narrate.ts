import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import { newId } from '../ids';
import { probeDuration } from '../media/render';
import { workDir } from '../paths';
import { stores } from '../store';
import type { Edit, Word } from '../types';
import { addVersion, loadWork, renderVersion } from './produce';

export const macVoices = [
  { id: 'mac', title: '婷婷 · 普通话', name: 'Tingting' },
  { id: 'meijia', title: '美佳 · 台湾国语', name: 'Meijia' },
  { id: 'sinji', title: '善怡 · 粤语', name: 'Sinji' },
];

export function linesForVoice(script: string) {
  const lines: string[] = [];
  for (const part of script.split(/(?<=[。！？；，、!?;,])|\n/u)) {
    const text = part.trim();
    if (!text) continue;
    const last = lines.at(-1);
    if (last && last.length + text.length <= 26 && !/[。！？!?]$/.test(last)) {
      lines[lines.length - 1] += text;
    } else if (text.length <= 26) {
      lines.push(text);
    } else {
      // Balance long clauses at word boundaries instead of leaving a one-word tail.
      const words = new Intl.Segmenter('zh', { granularity: 'word' });
      let start = 0;
      for (const { index } of words.segment(text)) {
        const remaining = text.length - start;
        if (remaining <= 26) break;
        const target = remaining / Math.ceil(remaining / 26);
        if (index - start < target || /[。，、！？；!?;,\s]/u.test(text[index])) continue;
        lines.push(text.slice(start, index).trim());
        start = index;
      }
      lines.push(text.slice(start).trim());
    }
  }
  return lines;
}

// Keep a real source movie and speech timings so the normal revision tools still work.
export async function narrate(id: string, images: string[], log: (line: string) => void) {
  const { work } = loadWork(id);
  const lines = linesForVoice(work.script);
  if (!lines.length || lines.length > 60) throw new Error('请使用 1–60 段的短视频脚本');
  if (images.length > lines.length) throw new Error(`这段脚本有 ${lines.length} 个分镜，请减少图片数量`);
  const dir = mkdtempSync(join(workDir(id), 'speech-'));
  const takeFile = join(workDir(id), 'narration.mp4');
  const transcript: Word[] = [];
  const run = (...args: string[]) => runCommand(args, dir, 180000);
  try {
    let start = 0;
    for (const [i, text] of lines.entries()) {
      log(`正在配音 · ${i + 1}/${lines.length}`);
      writeFileSync(join(dir, 'line.txt'), text.replace(/\[\[|\]\]/g, ''));
      await run('say', '-v', 'Tingting', '-f', 'line.txt', '-o', i + '.aiff');
      const end = start + await probeDuration(join(dir, i + '.aiff'));
      if (!(end > start)) throw new Error('Mac 未生成有效配音，请检查系统中文语音');
      transcript.push({ text, start, end });
      start = end;
    }
    writeFileSync(join(dir, 'audio.txt'), lines.map((_, i) => 'file ' + i + '.aiff').join('\n'));
    writeFileSync(join(dir, 'title.txt'), [...work.title].slice(0, 36).join(''));
    await run('magick', '-size', '1080x1920', 'gradient:#322a42-#12131c',
      '-fill', '#ff7951', '-draw', 'roundrectangle 462,555 618,572 8,8',
      '(', '-background', 'none', '-font', process.env.SHIZHEN_FONT || '/System/Library/Fonts/Hiragino Sans GB.ttc',
      '-pointsize', '78', '-gravity', 'center', '-size', '900x', '-fill', 'white', 'caption:@title.txt', ')',
      '-gravity', 'center', '-geometry', '+0-85', '-composite', 'title.png');
    await run('ffmpeg', '-y', '-loglevel', 'error', '-loop', '1', '-framerate', '30', '-i', 'title.png',
      '-f', 'concat', '-i', 'audio.txt', '-t', String(start), '-c:v', 'libx264', '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', takeFile);
    const by = { agent: 'narration' } as const;
    const edit: Edit = { segments: transcript.map(({ text, start, end }, i) => ({
      id: newId('seg'), src: { start, end }, caption: text, by,
      overlays: images.length ? [{ materialId: images[i % images.length], from: 0, to: end - start, layout: 'full' }] : [],
    })) };
    const video = await renderVersion({ ...work, takeFile }, 1, edit, { log });
    stores.works.update(id, w => ({ ...w, takeFile, transcript }));
    addVersion(id, { n: 1, parent: null, createdAt: new Date().toISOString(), edit, video, by,
      note: 'Mac 中文配音', changedSegmentIds: edit.segments.map(s => s.id) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
