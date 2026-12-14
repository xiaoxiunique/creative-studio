import { createContext, useContext } from 'react';
import type { ConversationSummary, Job, Material, Project, Topic, Work } from '../../server/types';
import type { ConversationData, ThreadData } from './useConversationData';

export type Route = { view: 'home' | 'ws' | 'lib' | 'chat' | 'works' | 'work' | 'settings' | 'accounts'; id?: string; t?: number; version?: number; focus?: string; cover?: boolean; publish?: boolean };

export function parseHash(h = location.hash): Route {
  const [path, q] = h.replace(/^#\/?/, '').split('?');
  const params = new URLSearchParams(q ?? '');
  const [view, id] = path.split('/');
  if (view === 'chat') return id ? { view, id, focus: params.get('focus') ?? undefined } : { view: 'ws' };
  if (view === 'process') return id && id !== 'next' ? { view: 'work', id } : { view: 'ws' };
  if (view === 'works' && id) return { view: 'work', id, cover: params.has('cover'), publish: params.has('publish'), version: Number(params.get('v')) || undefined, t: params.has('t') ? Number(params.get('t')) : undefined };
  if (view === 'lib') return { view: 'lib', focus: params.get('focus') ?? undefined };
  if (['ws', 'works', 'settings', 'accounts', 'home'].includes(view)) return { view: view as Route['view'] };
  return { view: 'home' };
}
export const go = (hash: string) => { location.hash = hash; };

interface Studio {
  ready: boolean; error: string | null;
  freeplay?: Project; projects: Project[]; materials: Material[]; works: Work[]; topics: Topic[]; jobs: Record<string, Job>;
  currentId: string | null; current: Project | null; setCurrent(id: string): void;
  switchProject(id: string): void;
  conversations: ConversationData<ConversationSummary[]>;
  chat: ConversationData<ThreadData>;
  route: Route; refresh(): Promise<void>; toast(msg: string): void; toasts: string[];
}
export const Ctx = createContext<Studio>(null as never);
export const useStudio = () => useContext(Ctx);

/** latest job for a work, from live events */
export const jobFor = (jobs: Record<string, Job>, workId: string) =>
  Object.values(jobs).filter((j) => j.workId === workId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
