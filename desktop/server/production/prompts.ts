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
