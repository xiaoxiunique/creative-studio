export function planProjectPrompt(sentence: string): string {
  return `用户想用一个视频创作工具开一个新项目，他是这么说的：
「${sentence}」

判断这是哪种项目，并整理成项目设置。类型只能是下面四种之一：
- personal-ip：本人出镜或以本人名义持续表达（个人 IP）
- hot-news：跟进某个领域的热点，快速出解读
- media：媒体号，按排期稳定产出
- ad：一次性的广告片、宣传片

只输出一个 JSON 代码块，字段：
{"name": "简短的项目名", "type": "上面四种之一", "settings": {"goal": "一句话目标", "audience": "给谁看", "avoid": ["不要出现的东西"], "sources": ["素材从哪来"], "review": "人在什么时候参与", "destination": "xiaohongshu|douyin|channels|export"}}
没提到的字段可以省略。用用户自己的说法，不要编造他没说的事实。`;
}

const EDIT_RULES = `edit.json 的格式：
{"segments": [{"id": "段 id", "src": {"start": 原片秒数, "end": 原片秒数}, "caption": "这段的字幕", "overlays": [{"materialId": "素材 id", "from": 相对本段开头的秒数, "to": 秒数, "layout": "full 或 pip"}]}]}
- src 是从原始口播里截取的区间，必须在原片长度以内；成片按 segments 的顺序拼接。
- overlays 是在这段里插入的画面：full 盖满画面，pip 在右上角小窗。materialId 只能用 materials.json 里有文件的素材。
- 字幕用本人原话（看 transcript.json），可以删口误、语气词，不要改写观点，不要编造他没说过的话。`;

export function producePrompt(work: { title: string }, project: { name: string; settings: { goal: string; audience: string; avoid: string[] } }): string {
  const s = project.settings;
  return `你在给「${project.name}」剪一条视频：「${work.title}」。
项目目标：${s.goal || '（没写）'}
给谁看：${s.audience || '（没写）'}
不要出现：${s.avoid.length ? s.avoid.join('、') : '（没写）'}

当前目录里有：
- transcript.json：口播的逐词转写，带时间戳
- script.md：口播稿
- materials.json：可以插入的素材
- edit.json：按停顿自动切好的初版剪辑单

你的任务：改写 edit.json，让它成为一条节奏好、能直接发的成片。剪掉重复、说错重来、太长的停顿；在讲到某个东西时插入对应的素材画面；字幕简洁。
${EDIT_RULES}
只修改 edit.json，不要创建别的文件。完成后用一句话说你做了什么。`;
}

export function revisePrompt(segmentIds: string[], instruction: string): string {
  return `当前目录的 edit.json 是一条视频的剪辑单。用户只对其中这几段不满意：${segmentIds.join('、')}。
用户的意见：「${instruction}」

只改这几段：可以调整它们的 src、caption、overlays，也可以把一段拆成几段或删掉。其它段一个字都不要动，顺序也不要变——系统会检查，动了别的段这次结果会被直接退回。
参考文件：transcript.json（逐词转写）、materials.json（素材）、script.md（口播稿）。
${EDIT_RULES}
只修改 edit.json。完成后用一句话说你改了什么。`;
}
