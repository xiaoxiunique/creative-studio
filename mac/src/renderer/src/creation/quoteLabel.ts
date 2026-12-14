import type { CreationQuote, CreationVersion } from './types';
import { versionTitle } from './rules';

// 只改展示文字，发给制作助手的引用仍包含原始定位信息。
export function quoteLabel(q: CreationQuote, versions: CreationVersion[]) {
  const version = versionTitle(q.version);
  if (q.kind === 'frame') return `${version} · ${q.at?.toFixed(1)} 秒`;
  if (q.kind !== 'segment') return q.label;
  const index = versions.find(v => v.version === q.version)?.segments.findIndex(s => s.id === q.segment) ?? -1;
  return `${version} · ${index < 0 ? '片段' : `第 ${index + 1} 段`}`;
}
