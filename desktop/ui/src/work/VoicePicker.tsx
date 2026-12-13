import { useRef, useState } from 'react';
import { api } from '../api';
import type { Catalog } from './useVoiceCatalog';

type Sample = { voice: string; notice?: string; audio: string };

export function VoicePicker({ catalog, voice, change, pause }: {
  catalog: Catalog; voice: string; change(id: string): void; pause?(): void;
}) {
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const player = useRef<HTMLAudioElement>(null);
  const request = useRef(0);
  const sound = catalog.voices.find(v => v.id === voice);
  const online = sound && voice !== 'none' && sound.summary !== 'Mac 本地配音';
  const warning = notice || ((voice === 'xiaoxiao' || sound?.summary === 'Fish Audio') && catalog.notice);

  async function listen() {
    pause?.();
    const audio = player.current!;
    if (playing) { audio.pause(); return; }
    const current = ++request.current;
    setLoading(true);
    try {
      const sample = await api.post<Sample>('/api/motion/voices/' + voice + '/sample');
      if (request.current !== current || player.current !== audio) return;
      if (sample.voice !== voice) change(sample.voice);
      setNotice(sample.notice ?? '');
      audio.src = 'data:audio/mp4;base64,' + sample.audio;
      await audio.play();
    } catch {
      if (request.current === current) setNotice('试听失败，请重试或选择本地音色。');
    } finally {
      if (request.current === current) setLoading(false);
    }
  }

  return <div className="voice-picker">
    <select aria-label="配音音色" value={voice} onChange={e => {
      request.current++; player.current?.pause(); setLoading(false); setNotice(''); change(e.target.value);
    }}>
      {catalog.voices.map(v => <option key={v.id} value={v.id}>
        {v.id === 'none' ? '不配音' : v.title + ' · ' + v.summary}
      </option>)}
    </select>
    {voice !== 'none' && <button type="button" className="btn xs ghost" disabled={loading} onClick={listen}>
      {loading ? '准备中…' : playing ? '停止' : '▷ 试听'}
    </button>}
    <audio ref={player} onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)} />
    {warning ? <small role="status">{warning}</small> : online && <small>试听和旁白将由 {sound.summary} 在线合成，可能产生费用。</small>}
  </div>;
}
