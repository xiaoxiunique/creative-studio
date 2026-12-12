// 测款：同一条视频配几套「封面大标题 + 笔记标题 + 正文第一句」（A / B / C），构建时和封面一起输出发布文案。
// 走搜索流量时，每套写一个主词 keyword（关键词调研选出来的搜索词），标题必须原样包含它；每套测的就是哪个主词带来搜索流量。
//
//   import { pitchStills, PLATFORMS } from '../../../lib/publish.mjs';
//   stills: pitchStills({ film: '旧号注销了，还能迁移吗', sizes: SIZES, cover: (W, H, p) => cover(W, H, { title: p.cover, … }),
//     pitches: [{ id: 'a', keyword: '主词（可选）', angle: '这一套测什么', title: '{平台}笔记标题', cover: '封面大标题\n第二行', lead: '正文第一句' }, …],
//     body: '正文（各套共用，接在 lead 后面）', tags: ['{平台}换号', '数据迁移', …], platforms: PLATFORMS })
//
// platforms：每个发布平台出一份文案，标题、正文、话题、第一句里的 {平台} 换成这个平台的叫法。
// 每份文案只允许出现自己那个平台的名字。不传 platforms 时只出一份 publish.md，{平台} 写成"小某书"。
// 输出 cover_<id>_<尺寸>.png（每套每种尺寸一张，各平台共用）和 publish[_<平台>].md（每套的主词、标题、正文、话题、对应封面）。
// 一个项目放好几篇笔记时（图文卡片）：prefix 给这一篇的文件名加前缀；pages 是封面之后那几张图的文件名，写进文案里提醒一起发。
// 构建前检查：笔记标题不超过 20 个字、包含主词；不出现别的平台名和网址（见 AGENTS.md「平台名」）。
const TITLE_MAX = 20;
export const BANNED = /小红书|抖音|快手|视频号|哔哩|B站|https?:|www\.|\.com\b|\.cn\b/i;

// 小红书上发的那份直接写平台名；发到别的平台的写"小某书"，和视频里的叫法一致（用户 2026-10-27 决定）
export const PLATFORMS = { xhs: { label: '发小红书', name: '小红书' }, other: { label: '发其他平台', name: '小某书' } };

export function pitchStills({ film, pitches, body, tags, sizes, cover, platforms = null, prefix = '', pages = [] }) {
  const ids = new Set();
  for (const p of pitches) {
    if (!/^[a-z]$/.test(p.id) || ids.has(p.id)) throw new Error(`测款 id 要是不重复的单个小写字母：${p.id}`);
    ids.add(p.id);
    if (BANNED.test(`${p.keyword ?? ''} ${p.cover}`)) throw new Error(`测款 ${p.id} 的主词或封面里有平台名或网址（封面各平台共用）`);
  }

  const keys = Object.keys(sizes), file = (p, k) => `${prefix}cover_${p.id}_${k}.png`;
  const sheet = ({ label, name }) => {
    const fill = s => (s ?? '').replaceAll('{平台}', name);
    // 自己平台的名字允许出现，别的平台名、网址不行
    const check = (what, s) => { if (BANNED.test(s.split(name).join(''))) throw new Error(`${label ?? ''}${what}里有别的平台名或网址：${s}`); };
    const list = pitches.map(p => {
      const q = { ...p, title: fill(p.title), lead: fill(p.lead) };
      if ([...q.title].length > TITLE_MAX) throw new Error(`${label ?? ''}测款 ${p.id} 的标题超过 ${TITLE_MAX} 字：${q.title}`);
      if (p.keyword && !q.title.includes(p.keyword)) throw new Error(`测款 ${p.id} 的标题没有原样包含主词「${p.keyword}」：${q.title}`);
      check(`测款 ${p.id} 的标题`, q.title); check(`测款 ${p.id} 的第一句`, q.lead);
      return q;
    });
    const text = fill(body), tagLine = tags.map(t => `#${fill(t)}`).join(' ');
    check('正文', text); check('话题', tagLine);
    return [`# 发布文案 · ${film}${label ? `（${label}）` : ''}`, '',
      `同一条${pages.length ? '笔记' : '视频'}，${list.length} 套封面 + 标题。每套发一个账号（或隔几天发一次），按 brief 的「## 发布记录」复盘。`,
      ...(pages.length ? ['', `封面之后按顺序再放这 ${pages.length} 张：${pages.join(' · ')}`] : []),
      ...list.flatMap(p => ['', `## ${p.id.toUpperCase()} · ${p.angle}`, '', ...(p.keyword ? [`主词：${p.keyword}`] : []), `封面：${keys.map(k => file(p, k)).join(' · ')}`, '',
        '标题：', p.title, '', '正文：', [p.lead, text].filter(Boolean).join('\n'), '', tagLine]), ''].join('\n');
  };
  const sheets = platforms ? Object.entries(platforms).map(([k, pf]) => [`${prefix}publish_${k}.md`, sheet(pf)]) : [[`${prefix}publish.md`, sheet({ name: '小某书' })]];

  return {
    ...Object.fromEntries(pitches.flatMap(p => keys.map(k => [file(p, k), () => cover(...sizes[k], p)]))),
    ...Object.fromEntries(sheets.map(([f, md]) => [f, () => md])),
  };
}
