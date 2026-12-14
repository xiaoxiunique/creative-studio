//! A video that opens on its cover: platforms (视频号) take the first frame as
//! the thumbnail, so the version's cover image goes in front for a moment.
//! The build is left alone; the merged copy lives in the store.

use std::path::{Path, PathBuf};

/// How long the cover stays on screen before the video starts.
pub const COVER_SECS: f64 = 0.5;

/// What ffprobe says about the video's picture.
struct Shape {
    w: u32,
    h: u32,
    fps: String,
}

async fn shape(video: &Path) -> Result<Shape, String> {
    let out = tokio::process::Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,r_frame_rate",
            "-of",
            "json",
        ])
        .arg(video)
        .output()
        .await
        .map_err(|e| format!("ffprobe 跑不起来：{e}"))?;
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
    let s = &v["streams"][0];
    match (
        s["width"].as_u64(),
        s["height"].as_u64(),
        s["r_frame_rate"].as_str(),
    ) {
        (Some(w), Some(h), Some(fps)) => Ok(Shape {
            w: w as u32,
            h: h as u32,
            fps: fps.to_string(),
        }),
        _ => Err("读不出视频的尺寸".into()),
    }
}

/// The video's width and height; None when ffprobe can't read them.
pub async fn video_size(video: &Path) -> Option<(u32, u32)> {
    shape(video).await.ok().map(|s| (s.w, s.h))
}

/// The version's cover of the video's own shape, `cover_*` PNGs first.
fn cover_of(project_dir: &Path, images: &[String], w: u32, h: u32) -> Option<PathBuf> {
    let mut found: Vec<PathBuf> = images
        .iter()
        .filter(|i| {
            let name = Path::new(i)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            name.contains("cover") && name.ends_with(".png")
        })
        .map(|i| project_dir.join(i))
        .filter(|p| {
            super::publish::png_size(p).is_some_and(|(cw, ch)| cw * h as u64 == ch * w as u64)
        })
        .collect();
    found.sort_by_key(|p| {
        !p.file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("cover_"))
    });
    found.into_iter().next()
}

/// `video` with its cover in front, written to `out`; `None` when the
/// version has no cover of that shape (the video goes as it is).
pub async fn with_cover(
    project_dir: &Path,
    images: &[String],
    video: &Path,
    out: &Path,
) -> Result<Option<PathBuf>, String> {
    let has_cover = images.iter().any(|i| i.contains("cover"));
    if !has_cover {
        return Ok(None);
    }
    let s = shape(video).await?;
    let Some(cover) = cover_of(project_dir, images, s.w, s.h) else {
        return Ok(None);
    };
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let (w, h, fps) = (s.w, s.h, s.fps);
    let graph = format!(
        "[0:v]scale={w}:{h},setsar=1,fps={fps},format=yuv420p[c];\
         [2:v]setsar=1,fps={fps},format=yuv420p[m];\
         [2:a]aresample=44100,aformat=channel_layouts=stereo[ma];\
         [c][1:a][m][ma]concat=n=2:v=1:a=1[v][a]"
    );
    let secs = COVER_SECS.to_string();
    let done = tokio::process::Command::new("ffmpeg")
        .args([
            "-y",
            "-loglevel",
            "error",
            "-loop",
            "1",
            "-framerate",
            &fps,
            "-t",
            &secs,
            "-i",
        ])
        .arg(&cover)
        .args([
            "-f",
            "lavfi",
            "-t",
            &secs,
            "-i",
            "anullsrc=r=44100:cl=stereo",
            "-i",
        ])
        .arg(video)
        .args([
            "-filter_complex",
            &graph,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "veryfast",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
        ])
        .arg(out)
        .output()
        .await
        .map_err(|e| format!("ffmpeg 跑不起来：{e}"))?;
    if !done.status.success() {
        let err = String::from_utf8_lossy(&done.stderr);
        return Err(format!(
            "封面合不进视频：{}",
            err.lines().last().unwrap_or("ffmpeg 出错")
        ));
    }
    Ok(Some(out.to_path_buf()))
}
