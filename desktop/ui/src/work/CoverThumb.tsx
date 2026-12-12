import type { Version, Work } from '../../../server/types';
import { coverUrl, videoUrl } from '../api';
import { firstFrame } from '../meta';

export function CoverThumb({ work, version }: { work: Work; version: Version }) {
  return work.coverUpdatedAt ? <img src={coverUrl(work)} alt="" />
    : <video muted playsInline preload="metadata" src={videoUrl(work.id, version.n) + '#t=' + firstFrame(version)} />;
}
