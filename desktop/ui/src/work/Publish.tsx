import { DEST_LABEL } from '../meta';
import { fileUrl } from '../api';
import { Sheet } from '../shell/Sheet';
import { useStudio } from '../store';

export interface Package { destination: string; title: string; body: string; tags: string[]; videoUrl: string; coverUrl: string }

export function Publish({ data, close }: { data: Package; close(): void }) {
  const { toast } = useStudio();
  const tags = data.tags.map(t => '#' + t).join(' ');
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); toast('已复制'); }
    catch { toast('请选中文案后手动复制'); }
  };
  const cover = fileUrl(data.coverUrl);
  return <Sheet label="发布包" onClose={close}>
    <h3>发布包</h3><div className="sd">{data.destination === 'export' ? '保存视频、封面和文案。' : `保存视频和封面，复制文案后到${DEST_LABEL[data.destination]}发布。`}</div>
    <div className="pubg">
      <img alt="封面" src={cover} style={{ width: '100%', borderRadius: 10 }} />
      <div className="stack">{[['标题', data.title], ['正文', data.body], ['话题', tags]].map(([label, value]) =>
        <div key={label}><button className="btn ghost xs" onClick={() => copy(value)}>复制{label}</button><p className="copy-text">{value}</p></div>)}</div>
    </div>
    <div className="sf"><a className="btn ghost sm" download={data.title + '.jpg'} href={cover}>保存封面</a>
      <a className="btn ghost sm" download={data.title + '.mp4'} href={fileUrl(data.videoUrl)}>保存视频</a>
      <button className="btn ghost sm" onClick={() => copy([data.title, data.body, tags].join('\n\n'))}>复制全部文案</button>
      <button className="btn sm" onClick={close}>完成</button></div>
  </Sheet>;
}
