import type { Segment } from '../../../server/types';

export function SpokenLines({ shot, previous }: { shot: Segment; previous?: Segment }) {
  if (!shot) return null;
  const lines = (['narration', 'subtitle'] as const).filter(k => shot[k] || previous?.[k]);
  if (!lines.length) return null;
  return <div className="spoken-lines" title="由制作助手按段提供，内容以成片为准">
    {lines.map(k => <div key={k}>
      <b>{k === 'narration' ? '旁白' : '字幕'}</b>
      {previous && previous[k] !== shot[k] && <><del>{previous[k] || '未标注'}</del> → </>}
      {shot[k] || '未标注'}
    </div>)}
  </div>;
}
