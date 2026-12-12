export type ProjectType = 'personal-ip' | 'hot-news' | 'media' | 'ad';
export const PROJECT_TYPES: ProjectType[] = ['personal-ip', 'hot-news', 'media', 'ad'];
export type AgentId = 'claude' | 'codex' | 'bp';
export const AGENT_IDS: AgentId[] = ['claude', 'codex', 'bp'];
export interface AgentChoice { agent: AgentId; model?: string }
export type Maker = AgentChoice | { agent: 'manual' };
export interface Trigger { kind: 'manual' | 'material' | 'schedule'; cron?: string }
export interface ProjectSettings {
  goal: string; audience: string; avoid: string[];
  sources: string[]; triggers: Trigger[];
  production: AgentChoice; review: string;
  destination: 'xiaohongshu' | 'douyin' | 'channels' | 'export';
}
export interface Project { id: string; name: string; type: ProjectType; settings: ProjectSettings; createdAt: string }
export type MaterialKind = 'photo' | 'screenshot' | 'video' | 'voice' | 'note' | 'link';
export interface Material {
  id: string; projectId: string | null; kind: MaterialKind; file?: string; text?: string;
  capturedAt: string; createdAt: string; clientId?: string;
}
export interface Topic {
  id: string; projectId: string; title: string; why: string; materialIds: string[];
  status: 'new' | 'used' | 'dismissed'; createdAt: string;
}
export interface Word { text: string; start: number; end: number }
/** from/to are seconds relative to the segment start */
export interface Overlay { materialId: string; from: number; to: number; layout: 'full' | 'pip' }
export interface Segment { id: string; src: { start: number; end: number }; caption: string; overlays: Overlay[]; by: Maker }
export interface Edit { segments: Segment[] }
export interface Version {
  n: number; parent: number | null; createdAt: string; edit: Edit; video: string | null;
  by: Maker; note: string; changedSegmentIds: string[];
}
export interface Comment { id: string; versionN: number; atSec: number; text: string; createdAt: string }
export interface Work {
  id: string; projectId: string; topicId: string | null; title: string; script: string;
  takeFile: string | null; transcript: Word[] | null; currentVersion: number | null;
  versions: Version[]; comments: Comment[]; createdAt: string; takeClientId?: string;
}
export type JobKind = 'produce' | 'revise' | 'topics' | 'script' | 'plan-project' | 'publish';
export interface Job {
  id: string; kind: JobKind; workId?: string; projectId?: string;
  status: 'queued' | 'running' | 'done' | 'failed'; error?: string; log: string[];
  createdAt: string; finishedAt?: string;
}
/** where a material appears in the rendered film */
export interface Usage { workId: string; versionN: number; segmentId: string; atSec: number }
export interface StudioEvent { type: 'project' | 'material' | 'topic' | 'work' | 'job'; id: string }
