import type { Segment } from '../../../server/types';
import { sourceMatch } from './timeline';

function CheckedLine({ line, speech }: { line: string; speech?: string }) {
  const clean = (s: string) => s.replace(/[\p{P}\s]/gu, '').toLowerCase();
  if (speech == null || clean(line) === clean(speech)) return line;
  const chars = [...line];
  const positions = chars.flatMap((c,i) => clean(c) ? [i] : []);
  const a = positions.map(i => clean(chars[i])), b = [...clean(speech)];
  let start = 0, end = 0;
  while (start < Math.min(a.length,b.length) && a[start] === b[start]) start++;
  while (end < Math.min(a.length,b.length) - start && a.at(-1-end) === b.at(-1-end)) end++;
  const lo = positions[start] ?? chars.length;
  const hi = start + end === a.length ? lo : positions[a.length-end-1] + 1;
  return <>{chars.slice(0,lo).join('')}<mark title="与成片转写不同，请听原片核对">
    {chars.slice(lo,hi).join('') || '…'}</mark>{chars.slice(hi).join('')}</>;
}

export function SpokenLines({ shot, previous }: { shot?: Segment; previous?: Segment[] }) {
  if (!shot) return null;
  const old = previous && sourceMatch(shot, previous);
  return <div className="spoken-lines">
    <div><b>成片转写</b>
      {!shot.speechPending && previous && (!old || old.speech == null || shot.speech == null) && <small>无法与上一版逐句对照 · </small>}
      {old?.speech != null && shot.speech != null && old.speech !== shot.speech &&
        <><del>{old.speech || '未识别到语音'}</del> → </>}
      {shot.speechPending ? '转写中…' : shot.speech == null ? '暂无转写，请听原片' : shot.speech || '未识别到语音'}
    </div>
    {(shot.narration || shot.subtitle) && <div><b>助手标注，未核实</b>
      {shot.narration && <>旁白：<CheckedLine line={shot.narration} speech={shot.speech} /></>}
      {shot.narration && shot.subtitle && ' · '}
      {shot.subtitle && <>字幕：<CheckedLine line={shot.subtitle} speech={shot.speech} /></>}
    </div>}
  </div>;
}
