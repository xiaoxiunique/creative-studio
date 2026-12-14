import { tmpdir } from 'node:os';
import { runCommand } from '../agents/run';
import { materialPath } from '../materials';
import { stores } from '../store';
import type { Material, MediaSize, ProjectReply } from '../types';
import { fingerprint } from './footage';

// Older and phone uploads don't carry dimensions. Probe only visible attachments,
// sharing in-flight reads with the refresh triggered by the same message.
const sizes = new Map<string, Promise<MediaSize | undefined>>();
async function probe(m: Material): Promise<MediaSize | undefined> {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file',
    '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation:format=duration',
    '-of', 'json', materialPath(m)], tmpdir(), 10000);
  const { streams, format } = JSON.parse(stdout);
  const video = streams?.[0];
  if (!video?.width || !video.height) return;
  const { width, height } = video;
  const duration = Number(format?.duration) || undefined;
  const rotated = video.side_data_list?.some((d: { rotation?: number }) => Math.abs(d.rotation ?? 0) % 180 === 90);
  return rotated ? { width: height, height: width, duration } : { width, height, duration };
}

function attachments(reply: ProjectReply) {
  return reply.attachmentIds ?? (reply.proposalId ? [] : reply.materialIds ?? []);
}

export async function withChatMedia(replies: ProjectReply[]) {
  if (!replies.length) return replies;
  const ids = new Set(replies.flatMap(attachments));
  const media: Record<string, MediaSize> = {};
  const queue = ids.values();
  async function read() {
    for (const id of queue) {
      const m = stores.materials.get(id);
      if (!m?.file || m.projectId !== replies[0].projectId || !['photo', 'screenshot', 'video'].includes(m.kind)) continue;
      const key = fingerprint(m);
      if (!key) continue;
      let pending = sizes.get(key);
      if (!pending) {
        pending = probe(m).catch(() => undefined);
        sizes.set(key, pending);
      }
      const size = await pending;
      if (size) media[id] = size;
    }
  }
  await Promise.all([read(), read(), read(), read()]);
  return replies.map(reply => {
    const entries = attachments(reply).filter(id => media[id]).map(id => [id, media[id]]);
    return entries.length ? { ...reply, media: Object.fromEntries(entries) } : reply;
  });
}
