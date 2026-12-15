# 拍板作品库

在这个目录里工作。只改本次指定的项目，保留原始素材和以前的成片。不要登录、发布或访问账号配置。

## 视频生成步骤

1. 读 `projects/<层级>/<项目名>/brief.md` 的诉求和规格。层级有 `demo`、`production`、`pipeline`。把首行标题改成简短的 `# 片名`，保留原话，补上分镜或修改记录。
2. 在项目目录下写 `story.json`，每段用一个固定的英文或数字 id。比例可选 `3:4`、`9:16`、`16:9`。各段 duration 单位为秒，按 24 帧取整，合计等于目标时长。画面示例为一段 5 秒的片子。

```json
{
  "ratio": "3:4",
  "scenes": [
    {
      "id": "harbor",
      "duration": 5,
      "image": "harbor.svg",
      "title": "港湾的清晨",
      "caption": "第一班渡船穿过薄雾。",
      "narration": "清晨的第一班渡船，正从薄雾里驶来。"
    }
  ]
}
```

每段都画一幅与内容相关的原创 SVG，或者使用有权使用的本地 PNG、JPEG。路径相对项目目录。SVG 写明宽高和 viewBox，使用基本形状和路径，不引用外部资源。插图会居中裁满画面，主体放在上面三分之二。底部自动排标题和字幕，图里不用再写字。纯色转场可用 `"background": "#214758"` 代替 image。标题和字幕要简短。同一段的旁白每秒约 4 个汉字，系统语音由 say 生成。不要配音时省略 narration。

3. 从作品库根目录运行 `./build <项目名> --note "初版"`。只需要 macOS 和 ffmpeg（含 ffprobe），无需注册索引或安装依赖。根据报错调整分镜后再试。成功时会自动生成下一个 `builds/vNNN/`，内有 `film.mp4`、`cover.png` 和 `manifest.json`。用 ffprobe 核对时长和音视频轨道，检查字幕与画面。
4. 修改时用引用版本的 manifest 定位到对应段落，优先修改现有文件。保持段落 id 不变，不要无故重写其余插图。运行 `./build <项目名> --note "简述修改"`。构建器比较相邻版本的文字、声音、图片内容、时长和比例，自动标出改动。不要手改历史版本。

## 拍板读取的格式

manifest.json 包含本地时间 `created`（YYYY-MM-DD HH:mm:ss）、总秒数 `duration`、说明 `note` 和按顺序排列的 `segments`。每段有 `id`、起始秒数 `t0`、持续秒数 `dur` 和 `change`（新增 new、改动 changed、未变 same）。构建器另存 source 供下次比较。
