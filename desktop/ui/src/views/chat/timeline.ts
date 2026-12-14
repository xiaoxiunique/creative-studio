import type { Job, Version, Work } from '../../../../server/types';
import { fileUrl } from '../../api';
import { jobFor } from '../../store';
import type { ChatReply } from '../../useConversationData';

const COUNT_TITLE_RE = /^(?:新对话|\d+\s*(?:张照片|张截图|个视频|段语音)(?:、\d+\s*(?:张照片|张截图|个视频|段语音))*)$/;

/** 对话标题是自动生成的数量标题（如「1 段语音」「6 张照片」）且已有作品时，改用作品标题。 */
export function conversationListTitle(title: string, work?: Pick<Work, 'title'>): string {
  const clean = title.trim();
  if (work?.title && (!clean || COUNT_TITLE_RE.test(clean))) return work.title;
  return clean || work?.title || '新对话';
}

export type ListActionStatus = { text: string; tone: 'waiting' | 'active' | 'failed' | 'normal' };

/**
 * 侧栏/抽屉行副标题：只在需要用户行动或正在制作时出现，说人话、不堆叠版本号与内部术语。
 * 历史草稿或已发布的已完成作品无需用户行动，返回 undefined。
 */
export function conversationActionStatus(work?: Work, job?: Job): ListActionStatus | undefined {
  if (!work) return undefined;
  if (job?.status === 'running' || job?.status === 'queued') {
    if (jobQuestion(job)) return { text: '等你回复', tone: 'waiting' };
    return { text: '制作中', tone: 'active' };
  }
  if (job && ['failed', 'interrupted', 'cancelled'].includes(job.status)) {
    return { text: '制作失败', tone: 'failed' };
  }
  const version = work.versions.find(v => v.n === work.currentVersion);
  if (!version) return undefined;
  if (version.motion && !version.motion.passed) return { text: '待修正', tone: 'normal' };
  if (version.motion?.draft) return undefined;
  const published = (work.publications ?? []).some(p => p.versionN === version.n && p.status === 'success');
  if (published) return undefined;
  return { text: '待审片', tone: 'normal' };
}

export function workCoverSrc(work: Work, version?: Version, job?: Job): string | undefined {
  const active = job?.status === 'running' || job?.status === 'queued';
  if (active && job?.preview) {
    return fileUrl('/api/jobs/' + job.id + '/preview?p=' + encodeURIComponent(job.preview));
  }
  if (!version) return undefined;
  const stamp = work.coverUpdatedAt && work.currentVersion === version.n ? '?ts=' + work.coverUpdatedAt : '';
  return fileUrl('/api/works/' + work.id + '/versions/' + version.n + '/cover' + stamp);
}

const FIVE_MINUTES_MS = 5 * 60 * 1000;

/** 仅首条有时间的消息、与上一条间隔超过 5 分钟或跨自然日时显示时间戳。 */
export function shouldShowTimestamp(currentIso?: string, previousIso?: string): boolean {
  if (!currentIso) return false;
  const current = new Date(currentIso);
  if (Number.isNaN(current.getTime())) return false;
  if (!previousIso) return true;
  const previous = new Date(previousIso);
  if (Number.isNaN(previous.getTime())) return true;
  if (current.toDateString() !== previous.toDateString()) return true;
  return current.getTime() - previous.getTime() > FIVE_MINUTES_MS;
}

/** 对话里回答制作提问时服务端落库的纯转发回执：UI 只留用户的回答气泡，不再冒出机械回复。 */
export function isForwardAck(reply: Pick<ChatReply, 'text' | 'jobId' | 'entry'>): boolean {
  return !reply.entry && !!reply.jobId && reply.text.trim() === '收到，已转给制作助手。';
}

export function jobQuestion(job?: Job): string | undefined {
  if (!job || (job.status !== 'running' && job.status !== 'queued')) return undefined;
  const line = job.log.findLast(item => /^(等你回复：|你：)/.test(item));
  return line?.startsWith('等你回复：') ? line.slice('等你回复：'.length).trim() : undefined;
}

export function waitingForAnswer(
  conversationId: string,
  works: Work[],
  jobs: Record<string, Job>,
  hasLocalOutgoing = false,
): { work: Work; job: Job; question: string } | undefined {
  if (hasLocalOutgoing) return undefined;
  for (const work of works) {
    if ((work.conversationId ?? work.id) !== conversationId) continue;
    const job = jobFor(jobs, work.id);
    const question = jobQuestion(job);
    if (job && question) return { work, job, question };
  }
  return undefined;
}

export type ChatItem =
  | { kind: 'message'; key: string; reply: ChatReply; showTime: boolean }
  | { kind: 'work'; key: string; reply: ChatReply; workId: string; showTime: boolean; progressMode: 'inline' | 'static' }
  | { kind: 'turn'; key: string; reply: ChatReply; workId: string; showTime: boolean }
  | { kind: 'versionGroup'; key: string; workId: string; versionN: number; noteReply?: ChatReply; versionReply: ChatReply; showTime: boolean }
  | { kind: 'activeProgress'; key: string; workId: string };

/**
 * 将服务端时间线整理为清晰、成组的展示块：
 * 1. 时间戳仅在间隔 > 5 分钟或跨天时显示；
 * 2. 同一次修改的说明（turn）与紧随其后的版本卡（version）成组；
 * 3. 正在改版（已有版本且运行中）的作品只在对话末尾保留一张原地更新的进度卡，上方旧作品卡保持成片态。
 */
export function buildChatItems(
  conversationId: string,
  replies: ChatReply[],
  works: Work[],
  jobs: Record<string, Job>,
): ChatItem[] {
  const workById = new Map(works.map(w => [w.id, w]));
  const items: ChatItem[] = [];
  const consumed = new Set<number>();

  // 预配对同作品同版本的「修改说明 turn」与「版本卡 version」，避免它们顺序错乱或被拆散。
  const noteForVersion = new Map<number, number>();
  for (let i = 0; i < replies.length; i++) {
    const r = replies[i];
    if (r.entry !== 'version' || !r.workId || r.versionN == null) continue;
    // 在邻近位置寻找同 workId + 同 versionN 且有说明文字的 turn（优先紧前，兼容旧数据紧后）。
    let match = -1;
    for (let j = i - 1; j >= 0 && j >= i - 2; j--) {
      const candidate = replies[j];
      if (!consumed.has(j) && candidate.entry === 'turn' && candidate.workId === r.workId
        && candidate.versionN === r.versionN && !candidate.question && candidate.text.trim()) {
        match = j;
        break;
      }
    }
    if (match < 0) {
      for (let j = i + 1; j < replies.length && j <= i + 2; j++) {
        const candidate = replies[j];
        if (!consumed.has(j) && candidate.entry === 'turn' && candidate.workId === r.workId
          && candidate.versionN === r.versionN && !candidate.question && candidate.text.trim()) {
          match = j;
          break;
        }
      }
    }
    if (match >= 0) {
      noteForVersion.set(i, match);
      consumed.add(match);
    }
  }

  let previousTime: string | undefined;
  const takeTime = (iso?: string) => {
    const show = shouldShowTimestamp(iso, previousTime);
    if (iso && !Number.isNaN(Date.parse(iso))) previousTime = iso;
    return show;
  };

  const activeRevisingWorks = new Set<string>();
  for (const w of works) {
    if ((w.conversationId ?? w.id) !== conversationId) continue;
    const job = jobFor(jobs, w.id);
    if (job && (job.status === 'running' || job.status === 'queued') && w.versions.length > 0) {
      activeRevisingWorks.add(w.id);
    }
  }

  for (let i = 0; i < replies.length; i++) {
    if (consumed.has(i)) continue;
    const r = replies[i];
    if (r.entry === 'version' && r.workId && r.versionN != null) {
      const noteIndex = noteForVersion.get(i);
      const noteReply = noteIndex != null ? replies[noteIndex] : undefined;
      const showTime = takeTime(noteReply?.createdAt || r.createdAt);
      items.push({
        kind: 'versionGroup',
        key: r.id,
        workId: r.workId,
        versionN: r.versionN,
        noteReply,
        versionReply: r,
        showTime,
      });
      continue;
    }
    if ((r.entry === 'receipt' || r.entry === 'work') && r.workId) {
      const showTime = takeTime(r.createdAt);
      items.push({
        kind: 'work',
        key: r.id,
        reply: r,
        workId: r.workId,
        showTime,
        progressMode: activeRevisingWorks.has(r.workId) ? 'static' : 'inline',
      });
      continue;
    }
    if (r.entry === 'turn' && r.workId) {
      if (!r.userText && !r.question && !r.text.trim()) continue;
      const showTime = takeTime(r.createdAt);
      items.push({ kind: 'turn', key: r.id, reply: r, workId: r.workId, showTime });
      continue;
    }
    const showTime = takeTime(r.createdAt);
    items.push({ kind: 'message', key: r.batchId ?? r.id, reply: r, showTime });
  }

  // 已有版本且正在制作新版的作品：在对话末尾原地更新唯一一张进度卡，避免翻上去找旧卡或出现两张进度卡。
  for (const workId of activeRevisingWorks) {
    if (workById.has(workId)) {
      items.push({ kind: 'activeProgress', key: 'progress:' + workId, workId });
    }
  }

  return items;
}
