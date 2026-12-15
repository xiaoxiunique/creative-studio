import { cn } from '@/lib/utils';
import { quoteKey, segmentQuote } from './rules';
import type { CreationQuote, CreationSegment, CreationVersion } from './types';

function segmentStyle(change: string) {
  if (change === 'changed') return 'bg-primary';
  if (change === 'new') return 'ring-1 ring-inset ring-primary';
  return 'bg-fill-strong';
}

export function segmentTitle(s: CreationSegment, index: number) {
  return `第 ${index + 1} 段 · ${s.t0.toFixed(1)}–${(s.t0 + s.dur).toFixed(1)} 秒`;
}

export function SegmentBar({ version, onSeek, quotes, onQuote }: {
  version: CreationVersion;
  onSeek: (at: number) => void;
  quotes?: CreationQuote[];
  onQuote?: (quote: CreationQuote) => void;
}) {
  if (!version.segments.length) return null;
  return (
    <>
      <div className="flex-none flex gap-1 h-2 w-[min(520px,100%)]">
        {version.segments.map((s, index) => {
          const quote = segmentQuote(version.version, s);
          const quoted = quotes?.some(q => quoteKey(q) === quoteKey(quote));
          return (
            <button
              key={s.id} className={cn('min-w-1 basis-0 rounded-sm hover:scale-y-150', segmentStyle(s.change), quoted && 'outline-1 outline-offset-2')}
              title={segmentTitle(s, index) + (onQuote ? '（右键引用）' : '')} aria-label={segmentTitle(s, index)}
              style={{ flexGrow: Math.max(0, s.dur) }}
              onClick={() => onSeek(s.t0)}
              onContextMenu={onQuote && (e => { e.preventDefault(); onQuote(quote); })}
            />
          );
        })}
      </div>
      <div className="flex items-center gap-3 text-caption leading-4 text-muted-foreground">
        {Object.entries({ changed: '本版改动', new: '新增', same: '未变' }).map(([key, label]) =>
          <span key={key} className="inline-flex items-center gap-1"><i className={cn('size-2 rounded-sm', segmentStyle(key))} />{label}</span>)}
      </div>
    </>
  );
}
