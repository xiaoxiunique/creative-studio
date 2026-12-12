// 文案体检：成片的台词（manifest 里每句的起止时间和文本）量成数字，再可选让固定的评审模型按同一套标准打分。
// 用户 2026-11-27 要求「文案好不好也要能量化」，和 tools/qc.mjs（画面体检）配着用，比较不同模型做的片子。
//
//   bun tools/copy-qc.mjs <项目> [版本] [--judge [模型]]
//       默认 builds/latest；结果写进 builds/<版本>/copy.json。
//       --judge 让评审模型（默认 公司/claude-opus-5-5，不管片子是谁做的都用它，分数才能比）按 7 项各打 1–5 分，
//       每项写理由、引原句，再列最该改的 3 处。不加 --judge 只算下面这些数（不花钱）。
//
// 量的数（都能对照着改）：
//   语速：全片每秒几个字；一句里超过 6.5 字 / 秒的（听着赶）
//   句长：平均每句多少字；超过 35 字的长句占比（耳朵跟不上）
//   开场：前 20 秒里有没有抛出问题（钩子）；前 45 秒有没有念目录（「今天讲这几件事：…、…、…」，用户 2026-11-27 定开场不列目录）
//   追问：每分钟几个问句；具体度：每分钟几个数字
//   书面腔 / AI 腔：命中的词和句子
//   重复：同一个 6 字片段出现 3 次以上
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stripPronunciation } from '../lib/pronunciation.mjs';

const ROOT = resolve(import.meta.dir, '..');
export const LIMITS = { fastCps: 6.5, longSentence: 35, hookSeconds: 20, repeatTimes: 3, repeatLen: 6, openingSeconds: 45 };
/** 写稿时最常见的书面腔、AI 腔：口播里出现就别扭 */
export const STIFF = ['此外', '值得注意的是', '值得一提的是', '总而言之', '综上所述', '不仅如此', '与此同时', '众所周知', '毋庸置疑', '不可磨灭',
  '扮演着', '至关重要', '深远的影响', '具有重要意义', '在这个过程中', '从某种意义上', '让我们', '接下来让我们', '首先', '其次', '最后，', '然而', '因此'];

const chars = (s) => [...s.replace(/[\s，。、：；！？「」『』（）《》“”‘’,.!?:;()"'\-—…·]/g, '')].length;

/** manifest → 按时间排好的台词 [{ at, end, text, segment }] */
export function linesOf(manifest) {
  return (manifest.segments ?? []).flatMap((s) => (s.voice ?? []).map(([a, b, text]) => ({ at: s.t0 + a, end: s.t0 + b, text: stripPronunciation(text), segment: s.id })));
}

/** topic：题目（brief 诉求开头），题目里的词、带数字的片段重复出现是正常的，不算重复说法 */
export function measure(lines, duration, topic = '') {
  const minutes = Math.max(duration, 1) / 60;
  const total = lines.reduce((n, l) => n + chars(l.text), 0);
  const speaking = lines.reduce((n, l) => n + Math.max(0, l.end - l.at), 0);
  const sentences = lines.flatMap((l) => l.text.split(/(?<=[。！？!?])/).map((t) => t.trim()).filter(Boolean).map((t) => ({ text: t, at: l.at, segment: l.segment })));
  const fast = lines.filter((l) => l.end > l.at && chars(l.text) / (l.end - l.at) > LIMITS.fastCps)
    .map((l) => ({ at: l.at, segment: l.segment, cps: +(chars(l.text) / (l.end - l.at)).toFixed(1), text: l.text }));
  const long = sentences.filter((s) => chars(s.text) > LIMITS.longSentence);
  const questions = sentences.filter((s) => /[？?]$/.test(s.text));
  const numbers = lines.reduce((n, l) => n + (l.text.match(/\d+(\.\d+)?|[一二三四五六七八九十百千万亿两]+(年|个|次|万|亿|岁|天|座|人|米|公里|分钟|小时)/g) ?? []).length, 0);
  const stiff = STIFF.flatMap((w) => lines.filter((l) => l.text.includes(w)).map((l) => ({ word: w, at: l.at, segment: l.segment, text: l.text })));
  const grams = new Map();
  for (const l of lines) {
    const t = [...l.text.replace(/[\s，。、：；！？「」（）,.!?]/g, '')];
    for (let i = 0; i + LIMITS.repeatLen <= t.length; i++) {
      const g = t.slice(i, i + LIMITS.repeatLen).join('');
      grams.set(g, (grams.get(g) ?? 0) + 1);
    }
  }
  const plain = topic.replace(/[\s，。、：；！？「」（）,.!?]/g, '');
  const repeats = [...grams].filter(([g, n]) => n >= LIMITS.repeatTimes && !/\d/.test(g) && ![...g].some((_, i) => i + 4 <= g.length && plain.includes(g.slice(i, i + 4)))).sort((a, b) => b[1] - a[1])
    // 一段长重复会拆成好几个 6 字片段，只留不互相包含的
    .filter(([g], i, all) => !all.slice(0, i).some(([h]) => h.includes(g.slice(1, -1)))).slice(0, 10).map(([text, times]) => ({ text, times }));
  const hook = questions.find((q) => q.at <= LIMITS.hookSeconds) ?? null;
  // 目录式预告：开场里一句「今天 / 这期 / 咱们 … 讲」后面跟着三项以上
  const contents = sentences.filter((x) => x.at <= LIMITS.openingSeconds && /(今天|这期|这一期|咱们|我们|接下来).{0,12}(讲|说|聊|捋|看)/.test(x.text)
    && (x.text.match(/[、，；：]/g) ?? []).length >= 3).map((x) => ({ at: x.at, segment: x.segment, text: x.text }));
  // 另一种念目录：「先弄清楚……然后……最后……」，分几句说完
  const opening = sentences.filter((x) => x.at <= LIMITS.openingSeconds);
  const steps = opening.map((x) => x.text).join('');
  const seq = steps.match(/(先|首先).{0,40}(然后|再|接着).{0,60}(最后|最终)/);
  if (seq && !contents.length) {
    const first = opening.find((x) => /先|首先/.test(x.text)) ?? opening[0];
    contents.push({ at: first.at, segment: first.segment, text: seq[0] });
  }
  const flags = [];
  if (!hook) flags.push(`前 ${LIMITS.hookSeconds} 秒没有抛出问题`);
  if (contents.length) flags.push('开场在列目录');
  if (long.length / Math.max(sentences.length, 1) > 0.2) flags.push(`长句（>${LIMITS.longSentence} 字）占 ${Math.round(long.length / sentences.length * 100)}%`);
  if (stiff.length) flags.push(`书面腔 ${stiff.length} 处`);
  if (fast.length) flags.push(`语速过快 ${fast.length} 句`);
  if (repeats.length) flags.push(`重复说法 ${repeats.length} 处`);
  return {
    chars: total, sentences: sentences.length,
    cps: +(total / Math.max(speaking, 1)).toFixed(2),
    avgSentence: +(total / Math.max(sentences.length, 1)).toFixed(1),
    longShare: +(long.length / Math.max(sentences.length, 1)).toFixed(2),
    questionsPerMin: +(questions.length / minutes).toFixed(1),
    numbersPerMin: +(numbers / minutes).toFixed(1),
    hook: hook && { at: hook.at, text: hook.text },
    contents, fast, long: long.map((s) => ({ at: s.at, segment: s.segment, text: s.text })), stiff, repeats, flags,
  };
}

const RUBRIC = [
  ['开场', '前 30 秒能不能让人想接着看：是不是从一个具体的时刻、画面讲起，20 秒内抛出核心问题；开场把这期要讲的几件事先念一遍（目录式预告）的，这项最多 2 分'],
  ['讲清楚', '因果和背景交代清楚没有，观众不查别的资料能不能听懂；专名第一次出现有没有一句解释'],
  ['口语', '像不像一个人在跟你聊：短句、口头说法；有没有书面腔、AI 腔、念稿感'],
  ['信息量', '具体的数字、人名、细节多不多；有没有注水、车轱辘话、重复'],
  ['推进', '是不是按观众会一路追问的问题往下讲，章节之间接得顺不顺'],
  ['结尾', '最后有没有一句能带走的落点，不空喊口号'],
  ['严谨', '有争议的说法有没有点明、两边都摆；有没有看着像编的'],
];

function judge(lines, brief, model) {
  const script = lines.map((l) => `[${l.segment} ${Math.floor(l.at / 60)}:${String(Math.floor(l.at % 60)).padStart(2, '0')}] ${l.text}`).join('\n');
  const prompt = `你是短视频文案评审。下面是一条中文科普口播视频的完整台词（每行带片段和时间），和它的制作要求。只看文案，不管画面。
按下面 7 项各打 1–5 分（5 = 可以直接拿去当范例，3 = 及格但平庸，1 = 明显有问题），每项写一句理由，并引一句原文作证据：
${RUBRIC.map(([k, d], i) => `${i + 1}. ${k}：${d}`).join('\n')}
再列出最该改的 3 处：引原句，说怎么改。
只输出 JSON，不要别的字：{"scores":{"开场":{"score":n,"why":"…","quote":"…"},…},"fixes":[{"quote":"…","how":"…"}]}

## 制作要求（节选）
${brief.slice(0, 3000)}

## 台词
${script}`;
  const r = spawnSync('bp', ['-p', prompt, '--model', model], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 15 * 60_000 });
  const text = (r.stdout ?? '').trim();
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  const out = JSON.parse(json);
  const scores = Object.values(out.scores ?? {}).map((s) => Number(s.score) || 0);
  return { model, ...out, total: scores.reduce((a, b) => a + b, 0), max: RUBRIC.length * 5 };
}

function projectDir(name) {
  for (const tier of readdirSync(join(ROOT, 'projects'))) {
    const d = join(ROOT, 'projects', tier, name);
    if (existsSync(join(d, 'builds'))) return d;
  }
  throw new Error(`找不到项目 ${name}`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const j = args.indexOf('--judge');
  const model = j >= 0 && args[j + 1] && !args[j + 1].startsWith('--') && args[j + 1].includes('/') ? args[j + 1] : '公司/claude-opus-5-5';
  const [name, version = 'latest'] = args.filter((a, i) => !a.startsWith('--') && !(j >= 0 && i === j + 1 && a.includes('/')));
  if (!name) { console.error('用法：bun tools/copy-qc.mjs <项目> [版本] [--judge [模型]]'); process.exit(2); }
  const pdir = projectDir(name);
  const dir = realpathSync(join(pdir, 'builds', version));
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const lines = linesOf(manifest);
  const brief = existsSync(join(pdir, 'brief.md')) ? readFileSync(join(pdir, 'brief.md'), 'utf8') : '';
  const topic = (brief.split('## 诉求')[1] ?? '').trim().split('\n')[0] ?? '';
  const r = { checked: new Date().toISOString(), limits: LIMITS, ...measure(lines, manifest.duration ?? 0, topic) };
  if (j >= 0) r.judge = judge(lines, brief, model);
  writeFileSync(join(dir, 'copy.json'), JSON.stringify(r, null, 2) + '\n');
  console.log(`${name} ${manifest.version}：${r.chars} 字 ${r.sentences} 句，语速 ${r.cps} 字/秒，平均每句 ${r.avgSentence} 字，长句 ${Math.round(r.longShare * 100)}%，`
    + `每分钟 ${r.questionsPerMin} 个问句、${r.numbersPerMin} 个数字${r.flags.length ? `；问题：${r.flags.join('、')}` : '；没有明显问题'}`);
  if (r.hook) console.log(`  开场问句（${r.hook.at.toFixed(0)} 秒）：${r.hook.text}`);
  for (const c of r.contents) console.log(`  开场目录（${c.at.toFixed(0)} 秒）：${c.text.slice(0, 50)}`);
  for (const s of r.stiff.slice(0, 8)) console.log(`  书面腔「${s.word}」：${s.segment} ——${s.text.slice(0, 40)}`);
  for (const s of r.repeats.slice(0, 5)) console.log(`  重复 ${s.times} 次：${s.text}`);
  if (r.judge) {
    console.log(`  评审（${r.judge.model}）：${r.judge.total} / ${r.judge.max}`);
    for (const [k, v] of Object.entries(r.judge.scores ?? {})) console.log(`    ${k} ${v.score}：${v.why}`);
    for (const f of r.judge.fixes ?? []) console.log(`    改：「${f.quote}」→ ${f.how}`);
  }
}
