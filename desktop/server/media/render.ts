import { tmpdir } from 'node:os';
import { runCommand } from '../agents/run';

export async function probeDuration(path: string, signal?: AbortSignal): Promise<number> {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration',
    '-of', 'csv=p=0', path], tmpdir(), 60000, undefined, signal);
  return Number(stdout.trim());
}

export async function probeMovie(path: string, signal?: AbortSignal) {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'V:0',
    '-show_entries', 'format=format_name,duration:stream=width,height,duration', '-of', 'json', path], tmpdir(), 60000, undefined, signal);
  const { streams, format } = JSON.parse(stdout);
  const video = streams[0];
  const duration = Number(format.duration);
  if (!format.format_name.split(',').includes('mp4') || !video?.width || !video.height ||
      !Number.isFinite(duration) || duration <= 0 || Number(video.duration) < duration - .1)
    throw Error('无效的 MP4 视频轨道');
  return { duration, aspectRatio: video.width + ':' + video.height };
}

// MP4 packet PTS, not decode order or an assumed nominal frame rate.
export async function frameTimes(path: string) {
  const { stdout } = await runCommand(['ffprobe','-v','error','-protocol_whitelist','file','-select_streams','V:0',
    '-show_entries','packet=pts_time','-of','csv=p=0',path],tmpdir(),60000);
  const pts = stdout.split('\n').map(line => parseFloat(line)).filter(t => Number.isFinite(t) && t >= 0);
  return [...new Set(pts)].sort((a,b) => a-b);
}
