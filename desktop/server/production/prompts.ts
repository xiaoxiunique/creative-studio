import type { ProjectSettings } from '../types';

const platforms = {
  xiaohongshu: '小红书', douyin: '抖音', channels: '视频号', kuaishou: '快手', weibo: '微博', bilibili: '哔哩哔哩',
  export: '导出成片，不指定平台',
};

export function planProjectPrompt(sentence: string): string {
  return `用户想用一个视频创作工具开一个新项目，他是这么说的：
「${sentence}」

按用户的目标整理项目设置，不推断职业、出镜方式、视频形式或发布平台。类型只用于整理项目：
- general：通用创作。用户没有明确以下用途时使用此项，包括私人记录、教学或任何其他目的。
- personal-ip：本人出镜或以本人名义持续表达（个人 IP）
- hot-news：跟进某个领域的热点，快速出解读
- media：媒体号，按排期稳定产出
- ad：一次性的广告片、宣传片

只输出一个 JSON 代码块，字段：
{"name": "简短的项目名", "type": "general|personal-ip|hot-news|media|ad", "settings": {"goal": "一句话目标", "audience": "给谁看", "avoid": ["不要出现的东西"], "sources": ["素材从哪来"], "review": "人在什么时候参与", "ratio": "用户指定的宽:高，例如16:9；未提则省略", "destination": "export|xiaohongshu|douyin|channels|kuaishou|weibo|bilibili"}}
严格保留用户指定的平台和比例（B站是 bilibili）。没提到的字段可以省略。用用户自己的说法，不要编造他没说的事实。`;
}

export function topicsPrompt(project: { name: string; settings: { goal: string; audience: string; avoid: string[] } },
  materials: { id: string; kind: string; text?: string; understanding?: string; capturedAt: string }[]): string {
  return `「${project.name}」这个项目的目标：${project.settings.goal || '（没写）'}；给谁看：${project.settings.audience || '（没写）'}；不要出现：${project.settings.avoid.join('、') || '（没写）'}。
下面是最近收进来的素材（id、类型、内容、时间）：
${materials.map((m) => `- ${m.id} [${m.kind}] ${m.understanding ?? m.text ?? '（文件）'} @ ${m.capturedAt}`).join('\n')}

根据用户的目标和素材提出最多 3 个视频选题。每个写清楚标题、选择它的理由（一句话）、用到哪些素材 id（只能用上面列出的 id）。
只输出一个 JSON 代码块：{"topics": [{"title": "...", "why": "...", "materialIds": ["..."]}]}`;
}

export function publishPrompt(work: { title: string; turns: unknown[] }, captions: string[], destination: ProjectSettings['destination']): string {
  return `交付目标：${platforms[destination]}。标题：${work.title}
本版对话（以最终画面为准）：${JSON.stringify(work.turns)}
成片片段描述：${captions.join(' / ')}

写发布文案：标题不超过 20 字；正文不超过 1000 字，语气符合用户意图，避免虚构事实；3–8 个话题标签（不带 #）。
只输出一个 JSON 代码块：{"title": "...", "body": "...", "tags": ["..."]}`;
}
