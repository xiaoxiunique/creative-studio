import type { Segment } from '../../../server/types';
import { sourceMatch } from './timeline';

export function SpokenLines({ shot, previous }: { shot?: Segment; previous?: Segment[] }) {
  if (!shot) return null;
  const old = previous && sourceMatch(shot, previous);
  return <div className="spoken-lines">
    <div><b>成片转写</b>
      {previous && (!old || old.speech == null || shot.speech == null) && <small>无法对应 · </small>}
      {old?.speech != null && shot.speech != null && old.speech !== shot.speech &&
        <><del>{old.speech || '未识别到语音'}</del> → </>}
      {shot.speech == null ? '暂无转写，请听原片' : shot.speech || '未识别到语音'}
    </div>
    {(shot.narration || shot.subtitle) && <div><b>助手标注，未核实</b>
      {[shot.narration && '旁白：' + shot.narration, shot.subtitle && '字幕：' + shot.subtitle].filter(Boolean).join(' · ')}
    </div>}
  </div>;
}
