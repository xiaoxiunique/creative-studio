import type { ProjectSettings, Version } from './types';

export function coverSize(v: Version, target?: ProjectSettings['destination']) {
  const [w, h] = (v.aspectRatio ?? v.motion?.ratio ?? '').split(':').map(Number);
  if (target === 'bilibili' || w > h) return { width: 1920, height: 1080, ratio: '16:9' };
  if (target === 'xiaohongshu' || (w / h >= .7 && target !== 'douyin') || (!h && target !== 'douyin'))
    return { width: 1080, height: 1440, ratio: '3:4' };
  return { width: 1080, height: 1920, ratio: '9:16' };
}

export function coverFilter({ width, height }: { width: number; height: number }) {
  const size = width + ':' + height;
  return 'scale=' + size + ':force_original_aspect_ratio=increase,crop=' + size + ',setsar=1';
}
