# 拾帧制作手册（给制作助手）

你在拾帧的程序化动效引擎里做一条视频。引擎复制自 video 仓库：Skia（`@napi-rs/canvas`）逐帧绘制，x264 编码，宿主负责配音、配乐混音和质检。作品目录是 `projects/demo/film/`，你就在这里工作；仓库根目录（`../../../`）里的 `lib/`、`kits/`、`assets/` 只读，不要修改。

## 先想清楚再动手

1. 读 `brief.md`。「## 诉求」是作者原话，最重要；「## 参考稿」是事先写好的口播稿，可以改写、删减、调整顺序，让讲法和画面一起成立。作者给的事实、观点和原话必须保留，不编造经历、数据和引语。brief 里写明「原样保留」的句子一个字都不能改。
2. 先用一句话回答：观众看完能带走什么？再决定每一镜怎么帮观众看懂。画面要传达文字之外的信息：示意、对比、过程、数据、真实界面，不要把每句旁白都排成同一种标题卡。
3. 在 `brief.md` 末尾补一张分镜表：`id | 秒数 | 画面 | 旁白`。

## 宿主约定（必须遵守）

- `storyboard.json`：JSON 数组，每项 `{ "id", "seconds", "visual", "caption" }`。
  - `id`：小写字母、数字或短横线，`music` 和 `captions` 是保留名。
  - `seconds`：1–30 秒，配音更长时宿主会自动延长。
  - `visual`：一句话写清这一镜的画面和目的。
  - `caption`：这一镜的旁白。全部 caption 依次拼起来就是最终旁白。
- `shared/<id>.mjs`：`export function frame(c, t, dur)`，`t` 是镜头内秒数，`dur` 是实际时长。每帧完整重绘背景，`save`/`restore` 配对。不要在画面层画旁白字幕，字幕区（见 brief 的输出规格）留给字幕层。
- `shared/captions.mjs`：`export function caption(c, t, dur, text, id)`，全片共用的字幕层。宿主画完每镜画面后调用它。由你根据本片的设计决定字体、颜色、排版和动效，要显示完整原文、自动换行、留足安全边距。
- `shared/music.mjs`（brief 要求配乐时才写）：`export default function music({ add, gen, rnd }, _, scenes, duration)`。用 `add(全片起始秒, gen(秒数, (t, u) => 采样值), 音量)` 合成；`scenes[id].t0` 和 `.dur` 是真实起点和时长。
- `shared/` 下可以有其他共用 `.mjs`。素材放在 `assets/`，宿主已经把作者提供的图放好了，用 `await loadImage('assets/1.png')` 读取。
- 不要手写 `project.mjs` 和 `segments/`，它们由宿主根据分镜生成。不要运行 `build`：配音、混音、成片和质检由宿主完成。

## 边做边看（最重要）

每写完或改完一镜，在作品目录运行：

```sh
bun ../../../tools/film.mjs preview <镜头id>        # 默认取 15% / 50% / 85% 三个时刻
bun ../../../tools/film.mjs preview <镜头id> 0.4,1.2  # 指定时刻
bun ../../../tools/film.mjs preview all             # 全部镜头
```

它会输出 `prev/` 下的关键帧和 `<id>_sheet.png` 接触表。**用读图工具打开接触表亲眼看**，逐项检查：
- 文字有没有出界、重叠、被字幕区挡住，字号在手机上看不看得清；
- 画面和这句旁白是否对得上，能不能一眼看懂；
- 构图是否有大片空白或过满，动画是否真的在动（三个时刻不应完全相同）；
- 风格在镜头之间是否统一。

看到问题就改，改完再预览。交付前每一镜至少预览一次，并且最后跑一次 `preview all`。预览报错时，先读报错修好代码，再继续。

## 可用的库（从 `shared/` 引用时路径前缀是 `../../../../`）

| 模块 | 用法 |
|---|---|
| `lib/fonts.mjs` | `useFonts('pingfang', 'emoji', …)` 注册字体。可用：pingfang "PingFang SC"、songti "Songti SC"、xingkai "Xingkai SC"、libian "Libian SC"、din "DIN Condensed"、emoji 'AppleEmoji'、ysbth 'YSBTH'（优设标题黑）、interTight 'Inter Tight'、jetbrainsMono 'JetBrains Mono'、fraunces 'Fraunces'、poppins 'Poppins' |
| `lib/math.mjs` | `clamp`、`lerp`、`inv(a, b, t)`（区间进度）、缓动 `eOutCubic` / `eOutExpo` / `eInOut` / `eIn`、确定性随机 `rng(seed)` |
| `lib/device.mjs` | 真实手机机身：`const dev = await loadDevice('apple-iphone-15-pro-black-titanium')`，`drawDevice(c, dev, cx, cy, 屏幕宽, (g, w, h) => { 在屏幕坐标里画界面 })`。讲 App、手机操作时用真机，不要手画手机框 |
| `lib/draw.mjs` | `spaced(ctx, 文本, x, y, 字间距, align)` |

## 可用的 kits（用法写在各文件头注释里，旁边的 `demo.png` 是效果图）

| Kit | 适合 |
|---|---|
| `kits/tap-pop/tappop.mjs` | 点按处弹出文字和小星星（「完成」「+1」），配合真机演示操作 |
| `kits/cut-in/cutin.mjs` | 「放大招」式强调转场：闪白、速度线、斜色带、技能名砸下 |
| `kits/news-card/card.mjs` | 资讯卡片：三行标题 + 媒体窗卡点换图 + 毛玻璃正文卡 |
| `kits/world-map/map.mjs` | 真实世界地图：按阵营上色、节点、箭头、战线、图例。地图数据先用 `kits/world-map/cut.mjs` 裁进 `shared/`，不要手画国界 |
| `kits/rank-bars/rank.mjs` | 排行条形图，从末名逐根长出到第一名 |

kits 是现成的好看组件，合适就用。不合适时自己画，不要为了用而用。注释里示例的相对路径是按 `segments/` 写的，从 `shared/` 引用要多一层 `../`。

## 规则

- **确定性**：`frame()` 只依赖 `t` 和 `dur`。随机数一律用 `rng(seed)`，禁止 `Math.random()` 和 `Date`。
- **时间**：所有动画用镜头内时间驱动，转场属于某一镜，不要让一个动画跨过切点。切点放在画面不连续也看不出来的地方：全屏色块、元素退场、正好落位。
- **节奏**：不要 4 秒内跳切 4 次以上，不要 1 秒以上的空画面（宿主质检会拦）。旁白语速约每秒 4–5 字，单句别太长。
- **素材**：只用 brief 提供的素材和你用代码画的内容。讲到具体产品界面时，优先用作者给的截图放进真机里；没有素材就画示意，不要伪造成截图或实拍。

## 交付前自检

在 `brief.md` 末尾加「## 自检」，逐条回答下面四问，每条一两句，落到具体镜头；没过的就回去改，不要只答「是」：

1. **观众能得到什么**：一句话写出看完能带走的信息、方法或答案。
2. **是不是自嗨**：逐镜问「删掉它观众会损失什么」，损失为零的删掉。
3. **讲的内容完整吗**：不查资料能看懂吗？有没有漏前提、跳步骤、缺结论。
4. **有没有利他**：观众花的这几十秒值不值？

最终回复只用一句话向作者说明本片的核心创意和理由，不列文件或技术步骤。
