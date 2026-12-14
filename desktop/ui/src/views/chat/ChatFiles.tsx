import { Download, FileText, Maximize, Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MediaSize } from '../../../../server/types';
import { fileUrl } from '../../api';
import { Dialog, DialogContent, DialogTitle } from '../../components/ui/dialog';
import { attachmentName, fmt } from '../../meta';
import { go } from '../../store';
import { StageBadge } from '../Materials';
import { kindFromFile } from '../uploadFiles';
import type { Attachment } from './useChatDraft';

function useSource({ file, material }: Attachment) {
  const [local] = useState(() => file ? URL.createObjectURL(file) : '');
  useEffect(() => () => { if (local) URL.revokeObjectURL(local); }, [local]);
  return local || (material?.file ? fileUrl('/api/materials/' + material.id + '/file') : '');
}

function FileCard({ item, size, remove, retry, inMessage }: {
  item: Attachment; size?: MediaSize; remove?(): void; retry?(): void; inMessage: boolean;
}) {
  const [open, show] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState<number>();
  const src = useSource(item);
  const m = item.material;
  const kind = m?.kind ?? kindFromFile(item.file!);
  const name = m ? attachmentName(m) : item.file!.name;
  const video = kind === 'video';
  const visual = video || kind === 'photo' || kind === 'screenshot';
  const seconds = size?.duration ?? m?.duration ?? duration;
  const library = () => { if (m) go('#/lib?focus=' + m.id); };
  const ratio = size ? size.width / size.height : 4 / 3;
  return <div className={'chat-file' + (inMessage ? ' posted' : '')}
    style={inMessage && visual ? { width: Math.min(300, 206 * ratio) + 2 } : undefined}>
    <button className="file-open" title={name} aria-label={name} onClick={visual ? () => show(true) : library}>
      {visual ? <span className="file-preview" style={inMessage ? { aspectRatio: ratio, width: '100%' } : undefined}>
        {src && (video ? <video muted playsInline preload="metadata" src={src + '#t=0.01'}
          onLoadedMetadata={e => setDuration(e.currentTarget.duration)} /> : <img alt="" src={src} />)}
        {video && <span className="chat-play"><Play size={11} fill="currentColor" />{seconds && Number.isFinite(seconds) ? fmt(seconds) : ''}</span>}
        {inMessage && m && <StageBadge m={m} />}
      </span> : <FileText size={16} />}
      {(!inMessage || !visual) && <span className="file-name">{name}</span>}
      {inMessage && !visual && m && <StageBadge m={m} />}
    </button>
    {inMessage && visual && <button className="file-name" title={name} aria-label={'在素材库查看 ' + name} onClick={library}>{name}</button>}
    {remove && <button className="remove-file" aria-label={'移除 ' + name} onClick={remove}><X size={13} /></button>}
    {item.progress !== undefined && <span className="file-progress">
      <progress value={item.progress} max={100} />{item.progress}%
    </span>}
    {item.error && <div className="file-error"><span title={item.error}>{item.error}</span>
      {retry && <button onClick={retry}>重试</button>}</div>}
    {open && <Dialog open onOpenChange={show}>
      <DialogContent className="media-viewer" aria-describedby={undefined}>
        <header><DialogTitle>{name}</DialogTitle>
          {m && <button onClick={library}>素材库</button>}
          <a href={src} download={name} aria-label="下载"><Download size={18} /></a>
        </header>
        {video ? <video ref={player} controls autoPlay playsInline src={src} /> : <img src={src} alt={name} />}
        {video && <button className="full-video" aria-label="全屏播放" onClick={() => {
          void player.current?.requestFullscreen().catch(() => player.current?.focus());
        }}><Maximize size={18} /></button>}
      </DialogContent>
    </Dialog>}
  </div>;
}

export function ChatFiles({ files, media, inMessage = false, remove, retry }: {
  files: Attachment[]; media?: Record<string, MediaSize>; inMessage?: boolean;
  remove?(item: Attachment): void; retry?(item: Attachment): void;
}) {
  if (!files.length) return null;
  return <div className="chat-files">{files.map(item =>
    <FileCard key={item.key} item={item} size={media?.[item.key]} inMessage={inMessage}
      remove={remove && (() => remove(item))} retry={retry && (() => retry(item))} />)}</div>;
}
