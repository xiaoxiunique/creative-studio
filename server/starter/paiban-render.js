// macOS 自带的 JavaScript for Automation。由 ./build 调用，不需要 Node 或 Bun。
ObjC.import("AppKit");
const fs = $.NSFileManager.defaultManager;
const root = ObjC.unwrap(fs.currentDirectoryPath);
const exists = path => fs.fileExistsAtPath(path);
const list = path => ObjC.deepUnwrap(fs.contentsOfDirectoryAtPathError(path, null));
const read = path => ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null));
function write(path, value) {
  if (!$(JSON.stringify(value, null, 2)).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null))
    throw Error("写入失败 " + path);
}
function exec(program, args) {
  const task = $.NSTask.alloc.init;
  task.launchPath = "/usr/bin/env";
  task.arguments = [program].concat(args.map(String));
  const pipe = $.NSPipe.pipe;
  task.standardOutput = pipe;
  task.launch;
  const data = pipe.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  if (task.terminationStatus !== 0) throw Error(program + " 执行失败");
  return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)).trim();
}

// 插图铺满画面，标题和字幕始终位于安全区域。排字交给 AppKit，兼容没有 drawtext 的 ffmpeg。
function frame(path, image, scene, w, h) {
  const canvas = $.NSImage.alloc.initWithSize($.NSMakeSize(w, h));
  const rect = $.NSMakeRect(0, 0, w, h);
  canvas.lockFocus;
  const bg = scene.background || "#214758";
  if (!/^#[0-9a-f]{6}$/i.test(bg)) throw Error("background 请用 #RRGGBB");
  const rgb = [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16) / 255);
  $.NSColor.colorWithSRGBRedGreenBlueAlpha(rgb[0], rgb[1], rgb[2], 1).setFill;
  $.NSRectFill(rect);
  if (image) {
    const art = $.NSImage.alloc.initWithContentsOfFile(image);
    if (!art.size.width || !art.size.height) throw Error("无法读取插图 " + image);
    const scale = Math.max(w / art.size.width, h / art.size.height);
    const a = art.size.width * scale, b = art.size.height * scale;
    art.drawInRectFromRectOperationFraction($.NSMakeRect((w-a)/2, (h-b)/2, a, b),
      $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  }
  const u = Math.min(w, h) / 1080;
  const lines = [];
  for (const [text, size, weight] of [[scene.title, 64, "Semibold"], [scene.caption, 42, "Regular"]]) {
    const attrs = $.NSMutableDictionary.alloc.init;
    attrs.setObjectForKey($.NSFont.fontWithNameSize("PingFangSC-" + weight, size*u), $.NSFontAttributeName);
    attrs.setObjectForKey($.NSColor.whiteColor, $.NSForegroundColorAttributeName);
    let row = "";
    for (const ch of Array.from(text)) {
      if (ch === "\n" || $(row + ch).sizeWithAttributes(attrs).width > w - 144*u) {
        lines.push({ row, attrs, dy: size*1.45*u });
        row = "";
      }
      if (ch !== "\n") row += ch;
    }
    if (row) lines.push({ row, attrs, dy: size*1.45*u });
  }
  const panel = lines.reduce((n, l) => n+l.dy, 110*u);
  if (panel > h * 0.48) throw Error(scene.id + " 字幕太长，请拆成两段");
  $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.04, 0.08, 0.12, 0.85).setFill;
  $.NSRectFill($.NSMakeRect(0, 0, w, panel));
  let y = panel - 36*u;
  for (const l of lines) {
    y -= l.dy;
    $(l.row).drawAtPointWithAttributes($.NSMakePoint(72*u, y), l.attrs);
  }
  canvas.unlockFocus;
  const rep = $.NSBitmapImageRep.imageRepWithData(canvas.TIFFRepresentation);
  if (!rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(path, true))
    throw Error("画面生成失败");
}

function run(args) {
  const name = args[0];
  if (!name || name.startsWith(".") || name.includes("/")) throw Error("用法：./build 项目名 --note 改动说明");
  const dir = ["pipeline", "production", "demo"].map(t => root + "/projects/" + t + "/" + name)
    .find(p => exists(p + "/brief.md"));
  if (!dir) throw Error("找不到项目 " + name);
  const story = JSON.parse(read(dir + "/story.json"));
  const size = {"3:4":[1080,1440], "9:16":[1080,1920], "16:9":[1920,1080]}[story.ratio || "3:4"];
  if (!size || !Array.isArray(story.scenes) || !story.scenes.length) throw Error("请检查 ratio 和 scenes");
  const builds = dir + "/builds";
  fs.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(builds, true, $({}), null);
  const versions = list(builds).filter(v => /^v\d{3,}$/.test(v)).sort((a,b) => Number(b.slice(1))-Number(a.slice(1)));
  const last = versions.find(v => exists(builds + "/" + v + "/manifest.json"));
  const previous = last ? JSON.parse(read(builds + "/" + last + "/manifest.json")).segments || [] : [];
  const version = "v" + ("00" + (versions.length ? Number(versions[0].slice(1))+1 : 1)).replace(/^0+(?=\d{3})/, "");
  const tmp = builds + "/." + ObjC.unwrap($.NSUUID.UUID.UUIDString);
  if (!fs.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(tmp, false, $({}), null)) throw Error("不能写入 builds");
  try {
    const segments = [], inputs = [], filters = [], pairs = [];
    let frames = 0;
    story.scenes.forEach((s, i) => {
      if (!s.id || !/^[a-zA-Z0-9_-]+$/.test(s.id) || segments.some(t => t.id === s.id) ||
          !Number.isFinite(s.duration) || s.duration < 0.5 || !s.title || !s.caption) throw Error("请检查第 " + (i+1) + " 段的 id、时长、标题和字幕");
      if (s.image && (s.image.startsWith("/") || s.image.split("/").includes(".."))) throw Error("插图应放在项目内");
      const image = s.image ? dir + "/" + s.image : null;
      const digest = image ? exec("/usr/bin/shasum", ["-a", "256", image]).split(" ")[0] : "";
      const count = Math.round(s.duration*24), dur = count/24;
      const source = {size, digest, title:s.title, caption:s.caption, background:s.background, narration:s.narration};
      const old = previous.find(t => t.id === s.id);
      const change = !old ? "new" : old.dur === dur && JSON.stringify(old.source) === JSON.stringify(source) ? "same" : "changed";
      segments.push({id:s.id, t0:frames/24, dur, change, source});
      frames += count;
      const still = tmp + "/" + i + ".png", voice = tmp + "/" + i + ".aiff";
      frame(still, image, s, size[0], size[1]);
      inputs.push("-loop", "1", "-framerate", "24", "-i", still);
      let speed = 1;
      if (s.narration) {
        exec("/usr/bin/say", ["-v", "Tingting", "-r", "205", "-o", voice, "--", s.narration]);
        const length = Number(exec("ffprobe", ["-v","error","-show_entries","format=duration","-of","csv=p=0",voice]));
        if (!length) throw Error("系统配音不可用，请检查婷婷语音或去掉旁白");
        speed = Math.max(1, length / (dur - 0.15));
        if (speed > 1.6) throw Error(s.id + " 旁白太长，请缩短");
        inputs.push("-i", voice);
      } else inputs.push("-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono");
      filters.push("[" + (2*i) + ":v]trim=end_frame=" + count + ",scale=" + size.join(":") + ",format=yuv420p,setpts=PTS-STARTPTS[v" + i + "]");
      filters.push("[" + (2*i+1) + ":a]aresample=44100,atempo=" + speed + ",apad,atrim=duration=" + dur + ",asetpts=PTS-STARTPTS[a" + i + "]");
      pairs.push("[v" + i + "][a" + i + "]");
    });
    filters.push(pairs.join("") + "concat=n=" + segments.length + ":v=1:a=1[out][sound]");
    exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin"].concat(inputs, [
      "-filter_complex", filters.join(";"), "-map", "[out]", "-map", "[sound]", "-r", "24", "-c:v", "libx264",
      "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-movflags", "+faststart", tmp + "/film.mp4"
    ]));
    fs.moveItemAtPathToPathError(tmp+"/0.png", tmp+"/cover.png", null);
    for (const file of list(tmp).filter(f => /^\d+\.png$|\.aiff$/.test(f))) fs.removeItemAtPathError(tmp+"/"+file, null);
    const now = new Date();
    const created = new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,19).replace("T"," ");
    write(tmp+"/manifest.json", {created, duration:frames/24, note:args[1] === "--note" ? args[2] : "", segments});
    if (!fs.moveItemAtPathToPathError(tmp, builds + "/" + version, null)) throw Error("版本已存在或目录不可写");
    return "已完成 " + version;
  } finally {
    if (exists(tmp)) fs.removeItemAtPathError(tmp, null);
  }
}
