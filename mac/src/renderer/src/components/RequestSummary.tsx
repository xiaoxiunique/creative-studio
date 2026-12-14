import type { PendingConfirmation } from '@shared/types';
import { useNow } from '../api';

const intent: Record<string, string> = {
  xhs_publish_note: '想替你发一条小红书笔记',
  channels_publish: '想替你发一条视频号视频',
  douyin_publish: '想替你发一条抖音视频',
  weibo_publish: '想替你发一条微博',
  weibo_publish_video: '想替你发一条视频微博',
  weibo_comment: '想替你评论微博',
  youtube_publish: '想替你上传 YouTube 视频',
  bilibili_publish: '想替你投稿哔哩哔哩',
  kuaishou_publish: '想替你发一条快手视频',
};

export function RequestSummary({ request }: { request: PendingConfirmation }) {
  const remaining = Math.max(0, 120 - Math.floor((useNow(1000) - request.createdAt) / 1000));
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto wrap-anywhere">
      <strong className="text-base">{request.client} {intent[request.tool] ?? '请求你的确认'}</strong>
      <p className="my-1">{request.summary}</p>
      <div className="flex items-start gap-3 text-xs text-muted-foreground">
        <details className="flex-1"><summary>详情</summary>{request.tool}</details>
        <div className="mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-fill-strong">
          <div className="h-full bg-primary" style={{ width: (remaining / 120) * 100 + '%' }} />
        </div>
        <span className="tabular-nums">{remaining} 秒后自动拒绝</span>
      </div>
    </div>
  );
}
