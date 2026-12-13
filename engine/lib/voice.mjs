// Voice-over: edge-tts (default), Fish Audio (recommended), or legacy manbo lines placed at given times,
// sped up only if a line overruns its slot (max 1.25×), music side-chain ducked under the voice, loudnorm -15 LUFS.
// Muxes onto video_silent.mp4 + soundtrack.wav. TTS clips & trimmed WAVs are cached in cacheDir by hash(engine, voice, rate, text),
// so remixing doesn't re-send unchanged lines or re-run ffmpeg/ffprobe.
import { $ } from 'bun';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadProjectPronunciation, stripPronunciation, toSpeakText } from './pronunciation.mjs';

const TRIM_FILTER = 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse';
const DEFAULT_DUCK = 'threshold=0.02:ratio=8:attack=15:release=350:makeup=1';
const MAX_DIRECT_CLIPS = 64;
const BATCH_SIZE = 48;

async function withRetry(fn, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try { return await fn(); }
    catch (err) {
      lastErr = err;
      if (attempt < retries) await Bun.sleep(attempt * 800);
    }
  }
  throw lastErr;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await worker(items[idx], idx);
    }
  }));
  return results;
}

function isFreshNonEmpty(file, refMtimeMs = 0) {
  if (!existsSync(file)) return false;
  const st = statSync(file);
  return st.isFile() && st.size > 0 && st.mtimeMs >= refMtimeMs;
}

export async function prepareVoiceClips({ voice: voice0, rate: rate0, engine: engine0 = 'edge', cast = {}, lines, cacheDir = 'vo', concurrency = 4, pronunciation = null, autoPronounce = true }) {
  mkdirSync(cacheDir, { recursive: true });
  const filePron = loadProjectPronunciation(process.cwd());
  const inlineMap = pronunciation && ('map' in pronunciation || 'ok' in pronunciation) ? (pronunciation.map ?? {}) : (pronunciation ?? {});
  const mergedPron = {
    map: { ...filePron.map, ...inlineMap },
    ok: [...new Set([...(filePron.ok ?? []), ...(pronunciation?.ok ?? [])])],
  };
  const results = await runPool(lines, concurrency, async ([t0, t1, text, who]) => {
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) {
      throw new Error(`"${text}": 非法时间槽 [${t0}, ${t1}]（必须满足 t1 > t0）`);
    }
    if (who && !cast[who]) throw new Error(`"${text}": no voice.cast entry for "${who}"`);
    const { voice = voice0, rate = rate0, engine = engine0, gain = 1 } = who ? cast[who] : {};
    const displayText = stripPronunciation(text);
    const speakText = toSpeakText(text, { pronunciation: mergedPron, autoFix: autoPronounce });
    const id = Bun.hash(engine === 'manbo' ? `manbo|${speakText}` : engine === 'fish' ? `fish|${voice}|${speakText}` : `${voice}|${rate}|${speakText}`).toString(36);
    const mp3 = `${cacheDir}/${id}.mp3`, raw = `${cacheDir}/${id}.src.wav`, wav = `${cacheDir}/${id}.wav`, durFile = `${cacheDir}/${id}.dur`;
    const src = engine === 'manbo' || engine === 'fish' ? raw : mp3;

    if (!isFreshNonEmpty(src)) {
      if (existsSync(src)) rmSync(src, { recursive: true, force: true });
      const ext = engine === 'manbo' || engine === 'fish' ? '.wav' : '.mp3';
      const part = `${cacheDir}/${id}.part.${process.pid}.${Math.random().toString(36).slice(2, 6)}${ext}`;
      try {
        await withRetry(async () => {
          rmSync(part, { recursive: true, force: true });
          if (engine === 'manbo') {
            await $`bun ${resolve(import.meta.dir, '..', 'tools', 'manbo-tts.mjs')} ${speakText} --out ${part} --format wav`.quiet();
          } else if (engine === 'fish') {
            await $`bun ${process.env.FISH_API_KEY ? ['--no-env-file'] : []} ${resolve(import.meta.dir, '..', 'tools', 'fish-tts.mjs')} ${speakText} --voice ${voice} --out ${part} --format wav`.quiet();
          } else {
            await $`uvx edge-tts --voice ${voice} --rate=${rate} --text ${speakText} --write-media ${part}`.quiet();
          }
          if (!existsSync(part) || !statSync(part).isFile() || statSync(part).size === 0) throw new Error(`TTS 输出为空：${displayText}`);
        }, engine === 'fish' ? 1 : 3);
        renameSync(part, src);
      } catch (err) {
        rmSync(part, { recursive: true, force: true });
        throw err;
      }
    }

    const srcMtime = statSync(src).mtimeMs;
    let d = NaN;
    if (isFreshNonEmpty(wav, srcMtime) && isFreshNonEmpty(durFile, srcMtime)) {
      d = +readFileSync(durFile, 'utf8').trim();
    }
    if (!Number.isFinite(d) || d <= 0) {
      const wavPart = `${wav}.part.${process.pid}.${Math.random().toString(36).slice(2, 6)}.wav`;
      try {
        await $`ffmpeg -y -loglevel error -i ${src} -af ${TRIM_FILTER} -ar 44100 -ac 2 ${wavPart}`;
        d = +(await $`ffprobe -v error -show_entries format=duration -of csv=p=0 ${wavPart}`.text()).trim();
        if (!Number.isFinite(d) || d <= 0) throw new Error(`"${displayText}": 音频裁剪后时长无效（${d}s）`);
        renameSync(wavPart, wav);
        writeFileSync(durFile, String(d));
      } catch (err) {
        rmSync(wavPart, { force: true });
        throw err;
      }
    }

    const tempo = Math.max(1, d / (t1 - t0));
    if (tempo > 1.25) throw new Error(`"${displayText}" needs ${tempo.toFixed(2)}x to fit — shorten it`);
    return { wav, t0, tempo, gain, d, text: displayText, speakText };
  });

  for (const c of results) {
    const note = c.speakText !== c.text ? `  [发音: ${c.speakText}]` : '';
    console.log(`${c.t0.toFixed(2)}s  ${(c.d / c.tempo).toFixed(2)}s  ×${c.tempo.toFixed(2)}  ${c.text}${note}`);
  }
  return results;
}

async function measureBedAdjust(music, bed) {
  if (!bed) return 0;
  // bed 以 -23 LUFS 的配乐为准：混音器按峰值归一，片子里有 boom 这类响的音效时配乐会被整体压低近 10 dB，
  // 所以先量配乐的整体响度，拉回 -23 再加 bed，配乐和人声的差距就不随音效变
  const m = [...(await $`ffmpeg -nostats -i ${music} -af ebur128 -f null -`.nothrow().quiet()).stderr.toString().matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop();
  return m && +m[1] > -70 ? bed + (-23 - +m[1]) : bed;
}

async function buildVoiceStem(clips, dur, tmpPrefix) {
  const tempFiles = [];
  const mixChunk = async (batch, outWav) => {
    const inputs = batch.flatMap(c => ['-i', c.wav]);
    const vo = batch.map((c, i) => `[${i}:a]atempo=${c.tempo.toFixed(4)}${c.gain !== 1 ? `,volume=${c.gain}` : ''},adelay=${Math.round(c.t0 * 1000)}:all=1[v${i}]`).join(';');
    const graph = `${vo};${batch.map((_, i) => `[v${i}]`).join('')}amix=inputs=${batch.length}:normalize=0,apad=whole_dur=${dur}[a]`;
    await $`ffmpeg -y -loglevel error ${inputs} -filter_complex ${graph} -map [a] -ar 44100 -ac 2 -t ${dur} ${outWav}`;
    tempFiles.push(outWav);
    return outWav;
  };
  const stemFiles = [];
  for (let i = 0; i < clips.length; i += BATCH_SIZE) {
    stemFiles.push(await mixChunk(clips.slice(i, i + BATCH_SIZE), `${tmpPrefix}_b${i}.wav`));
  }
  return { stemFiles, cleanup: () => { for (const f of tempFiles) rmSync(f, { force: true }); } };
}

export async function mixVoiceAudio({ clips, dur, music, outAudio, lufs = -15, bed = 0, duck = DEFAULT_DUCK }) {
  const bedDb = await measureBedAdjust(music, bed);
  const bedFilter = bedDb ? `[0:a]volume=${bedDb}dB[bed];[bed]` : '[0:a]';
  if (clips.length <= MAX_DIRECT_CLIPS) {
    const inputs = clips.flatMap(c => ['-i', c.wav]);
    const vo = clips.map((c, i) => `[${i + 1}:a]atempo=${c.tempo.toFixed(4)}${c.gain !== 1 ? `,volume=${c.gain}` : ''},adelay=${Math.round(c.t0 * 1000)}:all=1[v${i}]`).join(';');
    const graph = `${vo};${clips.map((_, i) => `[v${i}]`).join('')}amix=inputs=${clips.length}:normalize=0,highpass=f=90,acompressor=threshold=0.1:ratio=3:attack=5:release=120,volume=2.5,apad=whole_dur=${dur},asplit[vo1][vo2];` +
      `${bedFilter}[vo1]sidechaincompress=${duck}[duck];[duck][vo2]amix=inputs=2:normalize=0,loudnorm=I=${lufs}:TP=-1.5:LRA=11,aresample=44100[a]`;
    await $`ffmpeg -y -loglevel error -i ${music} ${inputs} -filter_complex ${graph} -map [a] -t ${dur} -c:a aac -b:a 256k ${outAudio}`;
    return;
  }
  const { stemFiles, cleanup } = await buildVoiceStem(clips, dur, `${outAudio}.stem`);
  try {
    const inputs = stemFiles.flatMap(f => ['-i', f]);
    const merge = stemFiles.length === 1
      ? `[1:a]highpass=f=90,acompressor=threshold=0.1:ratio=3:attack=5:release=120,volume=2.5,apad=whole_dur=${dur},asplit[vo1][vo2]`
      : `${stemFiles.map((_, i) => `[${i + 1}:a]`).join('')}amix=inputs=${stemFiles.length}:normalize=0,highpass=f=90,acompressor=threshold=0.1:ratio=3:attack=5:release=120,volume=2.5,apad=whole_dur=${dur},asplit[vo1][vo2]`;
    const graph = `${merge};${bedFilter}[vo1]sidechaincompress=${duck}[duck];[duck][vo2]amix=inputs=2:normalize=0,loudnorm=I=${lufs}:TP=-1.5:LRA=11,aresample=44100[a]`;
    await $`ffmpeg -y -loglevel error -i ${music} ${inputs} -filter_complex ${graph} -map [a] -t ${dur} -c:a aac -b:a 256k ${outAudio}`;
  } finally {
    cleanup();
  }
}

// engine: 'edge' (default), 'manbo', or 'fish' (voice = Fish Audio model id or a VOICES alias from tools/fish-tts.mjs, e.g. xuezhang); lufs: target loudness (default -15); lines: [[start, latest end, text], ...]
// duck: sidechaincompress options for how hard music dips under the voice (project.voice.duck)
// bed: dB applied to the music before it meets the voice (project.voice.bed, default 0 = untouched), counted from music levelled to -23 LUFS
// cast: { who: { engine, voice, rate, gain } } for dialogue — a line [start, latest end, text, who] is read by cast[who] (fields it leaves out come from the project voice)
export async function voiceOver({ voice: voice0, rate: rate0, engine: engine0 = 'edge', cast = {}, lines, dur, out, musicOnly = null, video = 'video_silent.mp4', music = 'soundtrack.wav', cacheDir = 'vo', lufs = -15, bed = 0, duck = DEFAULT_DUCK, preparedClips = null, pronunciation = null, autoPronounce = true }) {
  const clips = preparedClips ?? await prepareVoiceClips({ voice: voice0, rate: rate0, engine: engine0, cast, lines, cacheDir, pronunciation, autoPronounce });
  const bedDb = await measureBedAdjust(music, bed);
  const bedFilter = bedDb ? `[1:a]volume=${bedDb}dB[bed];[bed]` : '[1:a]';

  if (clips.length <= MAX_DIRECT_CLIPS) {
    const inputs = clips.flatMap(c => ['-i', c.wav]);
    const vo = clips.map((c, i) => `[${i + 2}:a]atempo=${c.tempo.toFixed(4)}${c.gain !== 1 ? `,volume=${c.gain}` : ''},adelay=${Math.round(c.t0 * 1000)}:all=1[v${i}]`).join(';');
    const graph = `${vo};${clips.map((_, i) => `[v${i}]`).join('')}amix=inputs=${clips.length}:normalize=0,highpass=f=90,acompressor=threshold=0.1:ratio=3:attack=5:release=120,volume=2.5,apad=whole_dur=${dur},asplit[vo1][vo2];` +
      `${bedFilter}[vo1]sidechaincompress=${duck}[duck];[duck][vo2]amix=inputs=2:normalize=0,loudnorm=I=${lufs}:TP=-1.5:LRA=11,aresample=44100[a]`;
    await $`ffmpeg -y -loglevel error -i ${video} -i ${music} ${inputs} -filter_complex ${graph} -map 0:v -map [a] -c:v copy -c:a aac -b:a 256k -shortest -movflags +faststart ${out}`;
  } else {
    const { stemFiles, cleanup } = await buildVoiceStem(clips, dur, `${cacheDir}/stem_${process.pid}`);
    try {
      const inputs = stemFiles.flatMap(f => ['-i', f]);
      const merge = stemFiles.length === 1
        ? `[2:a]highpass=f=90,acompressor=threshold=0.1:ratio=3:attack=5:release=120,volume=2.5,apad=whole_dur=${dur},asplit[vo1][vo2]`
        : `${stemFiles.map((_, i) => `[${i + 2}:a]`).join('')}amix=inputs=${stemFiles.length}:normalize=0,highpass=f=90,acompressor=threshold=0.1:ratio=3:attack=5:release=120,volume=2.5,apad=whole_dur=${dur},asplit[vo1][vo2]`;
      const graph = `${merge};${bedFilter}[vo1]sidechaincompress=${duck}[duck];[duck][vo2]amix=inputs=2:normalize=0,loudnorm=I=${lufs}:TP=-1.5:LRA=11,aresample=44100[a]`;
      await $`ffmpeg -y -loglevel error -i ${video} -i ${music} ${inputs} -filter_complex ${graph} -map 0:v -map [a] -c:v copy -c:a aac -b:a 256k -shortest -movflags +faststart ${out}`;
    } finally {
      cleanup();
    }
  }
  if (musicOnly) await $`ffmpeg -y -loglevel error -i ${video} -i ${music} -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -ar 44100 -af loudnorm=I=${lufs}:TP=-1.5 -shortest -movflags +faststart ${musicOnly}`;
  console.log(`done → ${out}${musicOnly ? ` (+ ${musicOnly})` : ''}`);
}
