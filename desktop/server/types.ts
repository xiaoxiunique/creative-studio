import type { Mention } from './reviewMentions';

export type Ratio = '9:16' | '16:9' | '1:1';
export type FilmOptions = { ratio: Ratio; music: boolean; voice: string; direction: string };

export type ProjectType = 'general' | 'personal-ip' | 'hot-news' | 'media' | 'ad';
export const PROJECT_TYPES: ProjectType[] = ['general', 'personal-ip', 'hot-news', 'media', 'ad'];
export type AgentId = 'claude' | 'codex' | 'bp';
export const AGENT_IDS: AgentId[] = ['claude', 'codex', 'bp'];
export interface AgentChoice { agent: AgentId; model?: string }
export type Maker = AgentChoice | { agent: 'manual' | 'narration' };
export interface Trigger { kind: 'manual' | 'material' | 'schedule'; cron?: string }
export type PublishPlatform = 'xiaohongshu' | 'douyin' | 'channels' | 'kuaishou' | 'weibo' | 'bilibili';
export const PUBLISH_PLATFORMS: PublishPlatform[] = ['xiaohongshu', 'douyin', 'channels', 'kuaishou', 'weibo', 'bilibili'];
export type AccountStatus = 'unchecked' | 'ok' | 'expired' | 'verify' | 'banned' | 'error';
export type PublicationStatus = 'queued' | 'publishing' | 'success' | 'failed' | 'uncertain';
export type PublishVisibility = 'public' | 'private';
export interface Account {
  id: string; platform: PublishPlatform; uid: string; nickname: string; handle?: string | null;
  avatarUrl?: string | null; partition: string; status: AccountStatus; detail?: string;
  checkedAt?: string; createdAt: string; updatedAt: string;
}
export interface Publication {
  retryKey?: string;
  id: string; workId: string; versionN: number; accountId: string; platform: PublishPlatform;
  status: PublicationStatus; title: string; url?: string | null; error?: string; visibility?: PublishVisibility;
  createdAt: string; updatedAt: string;
}
export interface ProjectSettings {
  ratio?: string;
  templateId?: string;
  goal: string; audience: string; avoid: string[];
  sources: string[]; triggers: Trigger[];
  production: AgentChoice; review: string;
  destination: PublishPlatform | 'export';
  autoPublishAccounts?: string[];
}
export interface Inspiration { subjects: string[]; angles: string[] }
export interface Project { inspiration?: Inspiration; id: string; name: string; type: ProjectType; settings: ProjectSettings; createdAt: string }
export type MaterialKind = 'photo' | 'screenshot' | 'video' | 'voice' | 'note' | 'link';
/** 待理解 / 理解中 / 已理解 / 无法理解 */
export type MaterialStage = 'pending' | 'working' | 'ready' | 'failed';
export interface Material {
  id: string; projectId: string | null; kind: MaterialKind; file?: string; filename?: string; text?: string;
  capturedAt: string; createdAt: string; clientId?: string;
  duration?: number;
  stage?: MaterialStage;
  understanding?: string; understandingError?: string; understandingKey?: string;
}
export type MediaSize = { width: number; height: number; duration?: number };
export interface MaterialScanFrame { time: number; text: string; labels: string[] }
export interface MaterialScan { duration?: number; frames: MaterialScanFrame[] }
export interface MaterialCategoryGroup {
  name: string;
  source: 'ai' | 'rule';
  materialIds: string[];
}
export interface MaterialDayGroup {
  date: string;
  categories: MaterialCategoryGroup[];
}
export interface MaterialGroupsResult {
  days: MaterialDayGroup[];
  needsOrganize: boolean;
}
export interface ConversationSummary {
  /** 有作品的对话带上最近一条作品，列表用它的缩略图和状态。作品自己就是对话时 workId 等于 id。 */
  id: string; title: string; updatedAt: string; workId?: string;
}
export interface ProjectReply {
  /** 合并时间线：作品对话轮次、版本卡、开工回执。只出现在读取接口的返回里。 */
  entry?: 'turn' | 'version' | 'receipt' | 'work';
  /** 制作助手提出的问题（在轮次里） */
  question?: string;
  /** 版本卡对应的版本号 */
  versionN?: number;
  /** 作品对话轮次的序号，按作品独立 */
  seq?: number;
  /** One durable turn: userText/attachmentIds are immutable, text is the assistant snapshot. */
  status?: 'pending' | 'done' | 'stopped' | 'failed';
  revision?: number;
  activity?: string;
  error?: string;
  /** Actual attachments, as distinct from materialIds selected for production. */
  attachmentIds?: string[];
  referenceIds?: string[];
  conversationId?: string;
  batchId?: string;
  userText?: string;
  /** 开工回执对应的提议，两端重复确认时复用同一个任务。 */
  proposalId?: string;
  workId?: string;
  jobId?: string;
  /** 待确认的制作要求：有它且没有 workId 时，界面显示「开始制作」 */
  brief?: string;
  /** 可以直接照着念的口播文案：界面显示「提词器」 */
  script?: string;
  id: string;
  projectId: string;
  text: string;
  materialIds?: string[];
  createdAt: string;
}
export interface Topic {
  id: string; projectId: string; title: string; why: string; materialIds: string[];
  status: 'new' | 'used' | 'dismissed'; createdAt: string;
}
export interface Word { text: string; start: number; end: number }
/** from/to are seconds relative to the segment start */
export interface Overlay { materialId: string; from: number; to: number; layout: 'full' | 'pip' }
export interface Original { sentence?: number; materialId: string; kind: 'video' | 'image'; start: number; end: number }
export interface Segment { speechPending?: boolean; sourceId?: string; speech?: string; narration?: string; subtitle?: string; original?: Original; id: string; src: { start: number; end: number }; caption: string; overlays: Overlay[]; by: Maker }
export interface FilmStyle {
  name: string; layout: 'journal' | 'terminal' | 'cinema'; background: string; ink: string; accent: string;
  grade: 'natural' | 'warm' | 'cool' | 'mono'; size: number;
}
export interface Edit { segments: Segment[]; style?: FilmStyle }
export type EditNote = { at?: number; text: string };
export interface Version {
  editNotes?: EditNote[];
  shotBased?: boolean;
  uncheckedSegmentIds?: string[];
  inheritedPublish?: boolean;
  pickedFrom?: number[]; // Output slot i uses shot i from this version number.
  publish?: { title: string; body: string; tags: string[] };
  frameChecked?: boolean;
  outsideBoxSegmentIds?: string[];
  missingTailSeconds?: number;
  outsideSegmentIds?: string[];
  removedSegments?: number;
  aspectRatio?: string;
  materialIds?: string[];
  dub?: { n: number; voice: string; title: string };
  motion?: {
    ratio?: Ratio; music?: boolean;
    source: string; buildId?: string; separateCaptions?: boolean; draft: boolean; concept?: string; voice: string; voiceTitle?: string; direction: string; images: string[];
    visuals: string[]; report: string[]; passed: boolean;
  };
  n: number; parent: number | null; createdAt: string; edit: Edit; video: string | null;
  by: Maker; note: string; changedSegmentIds: string[];
}
export type ConversationTurn = {
  createdAt?: string;
  steps?: string[];
  discussion?: boolean;
  question?: string;
  reply: string;
  materialIds?: string[];
  message: string; versionN?: number; shot?: number; at?: number;
  mentions?: (Mention | Pick<Mention, 'name' | 'at'>)[];
};
export type Conversation = { brief?: string; turns: (ConversationTurn & { seq: number })[] };
export interface Comment { id: string; versionN: number; atSec: number; text: string; createdAt: string }
export interface Creation {
  brief: string; options: FilmOptions;
  turns: { message: string; reply: string }[];
}
export interface Work {
  /** 开工时所在的对话。删除对话时置空，作品就回到自己的对话。 */
  conversationId?: string | null;
  /** 开工时从 brief 取的标题；用户改过标题后不再被 title.txt 覆盖。 */
  autoTitle?: string;
  materialIds?: string[];
  creation?: Creation;
  coverUpdatedAt?: number;
  id: string; projectId: string; topicId: string | null; title: string; script: string;
  takeFile: string | null; transcript: Word[] | null; currentVersion: number | null;
  versions: Version[]; comments: Comment[]; createdAt: string; takeClientId?: string; preparedVersion?: number;
  /** latest publication per account, attached for both clients (not stored on the work row) */
  publications?: Publication[];
}
export type JobKind = 'produce' | 'revise' | 'topics' | 'script' | 'plan-project' | 'publish';
export interface JobStage { label: string; step: number; total: number }
export interface Job {
  batchId?: string;
  request?: { message: string; materialIds: string[]; shot?: number; at?: number };
  canInterject?: boolean;
  id: string; kind: JobKind; resultWorkId?: string; workId?: string; projectId?: string;
  videoAction?: 'film' | 'splice';
  status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled'; error?: string; log: string[];
  createdAt: string; finishedAt?: string;
  /** 客户端展示用：制作阶段和最近一张逐镜预览，不写回任务。 */
  stage?: JobStage; preview?: string;
}
/** A visual reference is not proof that a specific frame contains the material. */
export type Usage = { workId: string; versionN: number } & (
  { reference: true } | { reference?: false; segmentId: string; atSec: number }
);
export type StudioEvent =
  | { type: 'reply'; id: string; reply: ProjectReply }
  | { type: 'project' | 'material' | 'topic' | 'work' | 'job' | 'account' | 'publication'; id: string };

export type AssetTarget = { segmentId: string; overlayIndex?: number; materialId?: string; action: 'image' | 'add' | 'shot' };
export type AssetCue = { target?: AssetTarget; label: string; atSec: number; previewSec?: number; detail?: string };
export interface Asset {
  title: string;
  kind: 'text' | 'image' | 'video' | 'audio' | 'timeline';
  text?: string; url?: string; missing?: boolean;
  materialId?: string; cues?: AssetCue[];
  voices?: { id: string; title: string }[];
}
export interface AssetGroup { title: string; items: Asset[] }
