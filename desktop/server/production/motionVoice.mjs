// Only this preflight uses the in-repo engine's TTS configuration. No scene modules are imported.
import { $ } from 'bun';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sayLine } from './sayLine';

const dir = process.argv[2];
const { prepareVoiceClips } = await import(join(process.cwd(), 'lib/voice.mjs'));
const { toSpeakText } = await import(join(process.cwd(), 'lib/pronunciation.mjs'));
const { shots, voice } = JSON.parse(readFileSync(join(dir, 'storyboard.json'), 'utf8'));
const cacheDir = join(dir, '.cache/vo');
mkdirSync(cacheDir, { recursive: true });
if (voice.rate === 'local') {
  // Supply the Mac voice in the engine's source cache; use its normal trim, timing, ducking and mix.
  for (const { caption } of shots) {
    const text = toSpeakText(caption);
    const key = Bun.hash(`${voice.voice}|local|${text}`).toString(36);
    const mp3 = join(cacheDir, key + '.mp3');
    if (existsSync(mp3)) continue;
    const input = join(cacheDir, 'line.txt'), audio = join(cacheDir, 'line.aiff');
    writeFileSync(input, text.replace(/\[\[|\]\]/g, ''));
    sayLine(['say', '-v', voice.voice, '-f', input], audio);
    if (process.argv[3] === '--sample') {
      await $`ffmpeg -loglevel error -i ${audio} -t 10 -c:a aac ${join(dir, 'sample.m4a')}`;
      process.exit(0);
    }
    await $`ffmpeg -y -loglevel error -i ${audio} ${mp3}`;
  }
}
const clips = await prepareVoiceClips({ ...voice, concurrency: voice.engine === 'fish' ? 1 : 4, lines: shots.map(s => [0, 600, s.caption]), cacheDir });
if (process.argv[3] === '--sample') {
  await $`ffmpeg -loglevel error -i ${clips[0].wav} -t 10 -c:a aac ${join(dir, 'sample.m4a')}`;
}
writeFileSync(join(dir, 'voice-files.json'), JSON.stringify(clips.map(c => basename(c.wav))));
writeFileSync(join(dir, 'durations.json'), JSON.stringify(clips.map(c => c.d)));
