// 多音字与专名读音体检工具：检查台词中的高危多音字，验证是否已自动纠偏或显式注音，并可生成速听抽检串烧音频。
//
//   bun run polyphone-qc <项目> [版本] [--reel] [--strict] [--json]
//     - 写稿/构建前：自动读取 lines.mjs（或 segments/*.mjs），提前拦截高危多音字
//     - 构建后：读取 builds/<版本>/manifest.json（默认 builds/latest），写入 builds/<版本>/polyphone.json
//     - --reel：把本片所有命中多音字的片段从成片自动剪成一条速听串烧 builds/<版本>/polyphone_reel.mp3（20 秒听完全片多音字）
//     - --strict：存在未确认的高危（high）待核对项时退出码 1
//   bun run polyphone-qc --scan-all [前缀]
//     - 批量扫描 projects/demo|pipeline|production（可按前缀过滤，如 quanzhanshuo），统计高危多音字分布
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { analyzeText, loadProjectPronunciation } from '../lib/pronunciation.mjs';

const ROOT = resolve(import.meta.dir, '..');
const TIERS = ['pipeline', 'production', 'demo'];

export function findProjectDir(name, root = ROOT) {
  return [name, ...TIERS.map(t => join(t, name))]
    .map(p => resolve(root, 'projects', p))
    .find(p => existsSync(join(p, 'project.mjs')) || existsSync(join(p, 'lines.mjs')));
}

export function extractLinesFromManifest(manifest) {
  return (manifest.segments ?? []).flatMap(s =>
    (s.voice ?? []).map(([a, b, text]) => ({
      segment: s.id,
      at: +(s.t0 + a).toFixed(2),
      end: +(s.t0 + b).toFixed(2),
      text,
    }))
  );
}

export async function loadProjectLines(dir, version = 'latest') {
  const buildDir = join(dir, 'builds', version);
  const manifestPath = join(buildDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    const realDir = realpathSync(buildDir);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const hasPronLib = Boolean(manifest.pronunciation)
      || Boolean(manifest.remixedFrom)
      || Boolean(manifest.gitRev)
      || existsSync(join(realDir, 'src', '_lib', 'pronunciation.mjs'));
    const outName = Array.isArray(manifest.output) ? manifest.output[0] : manifest.output;
    const video = outName ? join(realDir, outName) : null;
    return {
      source: 'manifest',
      version: manifest.version,
      buildDir: realDir,
      video: video && existsSync(video) ? video : null,
      hasPronLib,
      lines: extractLinesFromManifest(manifest),
    };
  }
  const linesFile = join(dir, 'lines.mjs');
  if (existsSync(linesFile)) {
    const mod = (await import(`${linesFile}?t=${Date.now()}`)).default;
    const out = [];
    if (Array.isArray(mod)) {
      for (const item of mod) {
        if (typeof item === 'string') out.push({ segment: 'lines', at: null, end: null, text: item });
        else if (Array.isArray(item) && item.length >= 3) out.push({ segment: String(item[0]), at: null, end: null, text: String(item[2]) });
      }
    } else if (mod && typeof mod === 'object') {
      for (const [seg, arr] of Object.entries(mod)) {
        for (const text of arr ?? []) out.push({ segment: seg, at: null, end: null, text: String(text) });
      }
    }
    return { source: 'lines.mjs', version: null, buildDir: null, video: null, hasPronLib: true, lines: out };
  }
  const segDir = join(dir, 'segments');
  if (existsSync(segDir)) {
    const out = [];
    for (const f of readdirSync(segDir).filter(x => x.endsWith('.mjs')).sort()) {
      const txt = readFileSync(join(segDir, f), 'utf8');
      const seg = f.replace(/\.mjs$/, '');
      for (const m of txt.matchAll(/\[\s*[\d.]+\s*,\s*(?:[\d.]+\s*,\s*)?(['"`])((?:\\.|(?!\1).)+)\1/g)) {
        out.push({ segment: seg, at: null, end: null, text: m[2] });
      }
    }
    return { source: 'segments', version: null, buildDir: null, video: null, hasPronLib: true, lines: out };
  }
  throw new Error(`在 ${dir} 下未找到 builds/${version}/manifest.json、lines.mjs 或 segments/*.mjs`);
}

export function auditLines(lines, { pronunciation = null, hasPronLib = true } = {}) {
  const explicit = [];
  const autoFixed = [];
  const unappliedAutoFix = [];
  const review = [];

  for (const line of lines) {
    const a = analyzeText(line.text, { pronunciation, autoFix: true });
    for (const x of a.explicit) {
      explicit.push({ ...x, segment: line.segment, at: line.at, end: line.end, text: a.displayText });
    }
    for (const x of a.autoFixed) {
      const item = { ...x, segment: line.segment, at: line.at, end: line.end, text: a.displayText, speakText: a.speakText };
      autoFixed.push(item);
      if (!hasPronLib) unappliedAutoFix.push(item);
    }
    for (const x of a.review) {
      review.push({ ...x, segment: line.segment, at: line.at, end: line.end, text: a.displayText });
    }
  }

  const highReview = review.filter(r => r.severity === 'high');
  return {
    totalLines: lines.length,
    explicit,
    autoFixed,
    unappliedAutoFix,
    review,
    counts: {
      explicit: explicit.length,
      autoFixed: autoFixed.length,
      unappliedAutoFix: unappliedAutoFix.length,
      reviewHigh: highReview.length,
      reviewMedium: review.filter(r => r.severity === 'medium').length,
      reviewLow: review.filter(r => r.severity === 'low').length,
    },
  };
}

function fmtTime(sec) {
  if (sec == null) return '--:--';
  const m = Math.floor(sec / 60);
  const s = (sec - m * 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

export function buildReel(video, items, outMp3) {
  if (!video || !existsSync(video)) throw new Error('生成速听串烧需要先有已构建的成片视频');
  // 同一时间段/同一句去重，最多取 40 条避免串烧过长
  const unique = [];
  const seen = new Set();
  for (const it of items) {
    if (it.at == null || it.end == null) continue;
    const key = `${it.segment}|${it.at}|${it.word}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(it);
    if (unique.length >= 40) break;
  }
  if (!unique.length) return null;

  const tmpDir = `${outMp3}.tmp.${process.pid}`;
  mkdirSync(tmpDir, { recursive: true });
  try {
    const sil = join(tmpDir, 'sil.wav');
    spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.45', sil]);
    const listLines = [];
    const index = [];
    let cursor = 0;
    for (let i = 0; i < unique.length; i++) {
      const it = unique[i];
      const idx = it.text.indexOf(it.word);
      const ratio = idx >= 0 ? idx / Math.max(1, it.text.length) : 0.5;
      const lineDur = Math.max(1.5, it.end - it.at);
      const center = it.at + lineDur * ratio;
      const start = Math.max(0, Math.max(it.at - 0.1, center - 1.3));
      const dur = Math.min(3.8, Math.max(1.8, it.end - start + 0.15));
      const clip = join(tmpDir, `c${String(i).padStart(2, '0')}.wav`);
      spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(start), '-t', String(dur), '-i', video, '-vn', '-ar', '24000', '-ac', '1', clip]);
      listLines.push(`file '${clip}'`, `file '${sil}'`);
      index.push({ reelAt: +cursor.toFixed(1), videoAt: it.at, segment: it.segment, word: it.word, pinyin: it.pinyin ?? '', speak: it.speak ?? '', text: it.text });
      cursor += dur + 0.45;
    }
    const listPath = join(tmpDir, 'list.txt');
    writeFileSync(listPath, listLines.join('\n'));
    const res = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listPath, '-c:a', 'libmp3lame', '-b:a', '96k', outMp3]);
    if (res.status !== 0) throw new Error(`ffmpeg 拼接速听串烧失败（exit ${res.status}）`);
    return { outMp3, duration: +cursor.toFixed(1), index };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function scanAll(prefix = '') {
  const summary = new Map();
  let projCount = 0;
  let unappliedProjects = 0;
  for (const tier of TIERS) {
    const tdir = join(ROOT, 'projects', tier);
    if (!existsSync(tdir)) continue;
    for (const d of readdirSync(tdir, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name).sort()) {
      if (prefix && !d.startsWith(prefix)) continue;
      const pdir = join(tdir, d);
      if (!existsSync(join(pdir, 'builds/latest/manifest.json')) && !existsSync(join(pdir, 'lines.mjs'))) continue;
      projCount++;
      const loaded = await loadProjectLines(pdir, 'latest');
      const pron = loadProjectPronunciation(pdir);
      const report = auditLines(loaded.lines, { pronunciation: pron, hasPronLib: loaded.hasPronLib });
      if (report.unappliedAutoFix.length) unappliedProjects++;
      for (const x of [...report.autoFixed.map(r => ({ ...r, kind: 'AUTO_FIX' })), ...report.review.map(r => ({ ...r, kind: `REVIEW(${r.severity})` }))]) {
        const key = `${x.kind}|${x.word}`;
        const rec = summary.get(key) ?? { kind: x.kind, word: x.word, pinyin: x.pinyin, count: 0, eps: new Set() };
        rec.count++;
        rec.eps.add(d);
        summary.set(key, rec);
      }
    }
  }
  const rows = [...summary.values()].sort((a, b) => (a.kind === 'AUTO_FIX' ? 0 : 1) - (b.kind === 'AUTO_FIX' ? 0 : 1) || b.count - a.count);
  console.log(`扫描 ${projCount} 个项目（前缀: ${prefix || '全部'}），其中 ${unappliedProjects} 个旧版本尚未应用多音字自动纠偏：\n`);
  for (const r of rows.slice(0, 60)) {
    const sample = [...r.eps].slice(0, 3).join(', ');
    console.log(`${r.kind.padEnd(14)} ${String(r.count).padStart(4)}次  ${String(r.eps.size).padStart(3)}期  ${r.word.padEnd(8)}  ${(r.pinyin || '').padEnd(18)}  e.g. ${sample}`);
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const scanIdx = argv.indexOf('--scan-all');
  if (scanIdx >= 0) {
    const prefix = argv[scanIdx + 1] && !argv[scanIdx + 1].startsWith('--') ? argv[scanIdx + 1] : '';
    await scanAll(prefix);
    process.exit(0);
  }

  const pos = argv.filter(a => !a.startsWith('--'));
  const name = pos[0];
  const ver = pos[1] ?? 'latest';
  const wantReel = argv.includes('--reel');
  const strict = argv.includes('--strict');
  const asJson = argv.includes('--json');

  if (!name) {
    console.log('usage: bun run polyphone-qc <project> [version] [--reel] [--strict] [--json]\n       bun run polyphone-qc --scan-all [prefix]');
    process.exit(1);
  }

  const dir = findProjectDir(name);
  if (!dir) { console.error(`找不到项目：${name}`); process.exit(1); }

  const loaded = await loadProjectLines(dir, ver);
  const pron = loadProjectPronunciation(dir);
  const report = auditLines(loaded.lines, { pronunciation: pron, hasPronLib: loaded.hasPronLib });

  let reel = null;
  if (wantReel) {
    const reelTarget = [...report.unappliedAutoFix, ...report.autoFixed, ...report.review];
    const outMp3 = loaded.buildDir ? join(loaded.buildDir, 'polyphone_reel.mp3') : join(dir, 'prev', 'polyphone_reel.mp3');
    mkdirSync(resolve(outMp3, '..'), { recursive: true });
    reel = buildReel(loaded.video, reelTarget, outMp3);
  }

  const payload = {
    project: name,
    source: loaded.source,
    version: loaded.version,
    hasPronLib: loaded.hasPronLib,
    ...report,
    reel,
  };

  if (loaded.buildDir) {
    writeFileSync(join(loaded.buildDir, 'polyphone.json'), JSON.stringify(payload, null, 2));
  }

  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`多音字检查 · ${name}${loaded.version ? ` (${loaded.version})` : ` (${loaded.source})`} · 共 ${report.totalLines} 句`);
    if (report.unappliedAutoFix.length) {
      console.log(`\n[需重渲] 该版本构建时尚未接入多音字自动纠偏，命中 ${report.unappliedAutoFix.length} 处确定易错词（重新 build 即可自动修正）：`);
      for (const x of report.unappliedAutoFix) {
        console.log(`  ${fmtTime(x.at)} [${x.segment}] ${x.word} → ${x.speak} (${x.pinyin}) · ${x.text}`);
      }
    } else if (report.autoFixed.length) {
      console.log(`\n[已自动纠偏] ${report.autoFixed.length} 处（字幕保持原字，TTS 自动替换为同音读法）：`);
      for (const x of report.autoFixed) {
        console.log(`  ${fmtTime(x.at)} [${x.segment}] ${x.word} → ${x.speak} (${x.pinyin || x.source}) · ${x.text}`);
      }
    }
    if (report.explicit.length) {
      console.log(`\n[行内显式注音] ${report.explicit.length} 处：`);
      for (const x of report.explicit) {
        console.log(`  ${fmtTime(x.at)} [${x.segment}] {{${x.word}|${x.speak}}} · ${x.text}`);
      }
    }
    if (report.review.length) {
      console.log(`\n[高危待核对] ${report.review.length} 处（高危 ${report.counts.reviewHigh} · 中危 ${report.counts.reviewMedium} · 低危 ${report.counts.reviewLow}）：`);
      for (const x of report.review) {
        console.log(`  ${fmtTime(x.at)} [${x.segment}] [${x.severity}] ${x.word} (${x.pinyin}) — ${x.tip}`);
        console.log(`        原句：${x.text}`);
      }
      console.log('\n提示：确认读对的词可写进项目 pronunciation.json 的 {"ok": ["词"]}，需强制改读音的可在台词写 {{原字|读法}} 或写进 pronunciation.json 的 {"map": {"词": "读法"}}。');
    }
    if (!report.autoFixed.length && !report.explicit.length && !report.review.length) {
      console.log('\n未发现高危多音字 ✓');
    }
    if (reel) {
      console.log(`\n[速听抽检串烧] 已生成 ${reel.outMp3}（共 ${reel.index.length} 处，${reel.duration}s）：`);
      for (const r of reel.index) {
        console.log(`  串烧 ${String(r.reelAt).padStart(5)}s ← 原片 ${fmtTime(r.videoAt)} [${r.segment}] ${r.word}${r.speak ? ` → ${r.speak}` : ''} (${r.pinyin})`);
      }
    }
  }

  if (report.unappliedAutoFix.length > 0) process.exit(1);
  if (strict && report.counts.reviewHigh > 0) process.exit(1);
}
