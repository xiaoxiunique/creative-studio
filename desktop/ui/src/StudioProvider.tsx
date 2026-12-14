import { Ctx, go, parseHash, type Route } from './store';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConversationSummary, Job, Material, Project, Topic, Work } from '../../server/types';
import { api, ApiError, subscribe } from './api';
import { upsertReply, useConversationData, type ThreadData } from './useConversationData';
import { importReviews } from './work/importReviews';

const savedSpace = () => sessionStorage.getItem('shizhenSpace') || localStorage.getItem('shizhenProject');

export function StudioProvider({ children }: { children: ReactNode }) {
  const [spaces, setProjects] = useState<Project[]>([]);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [works, setWorks] = useState<Work[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentId, setCurrentId] = useState(savedSpace);
  const [route, setRoute] = useState<Route>(parseHash());
  const [toasts, setToasts] = useState<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const revision = useRef(0);
  const migration = useRef<Promise<void>>(undefined);
  const jobsRevision = useRef(0);
  const refreshJobs = useCallback(async () => {
    const request = ++jobsRevision.current;
    const recent = await api.get<Job[]>('/api/jobs');
    if (request === jobsRevision.current) setJobs(Object.fromEntries(recent.map(j => [j.id, j])));
  }, []);

  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const [p, m, w] = await Promise.all([api.get<Project[]>('/api/spaces'), api.get<Material[]>('/api/materials'), api.get<Work[]>('/api/works'), refreshJobs()]);
      const t = (await Promise.all(p.map((x) => api.get<Topic[]>(`/api/projects/${x.id}/topics`)))).flat();
      migration.current ??= importReviews(w);
      await migration.current;
      if (request !== revision.current) return;
      setProjects(p); setMaterials(m); setWorks(w); setTopics(t); setError(null);
    } catch (e) {
      if (request !== revision.current) return;
      setError((e as Error).message);
    }
    setReady(true);
  }, [refreshJobs]);

  const projects = useMemo(() => spaces.filter(p => !p.inspiration), [spaces]);
  const freeplay = spaces.find(p => p.inspiration);
  const chatId = route.view === 'chat' ? route.id : undefined;
  const viewing = (route.view === 'work' || chatId) ? works.find(w => w.id === route.id) : undefined;
  const chat = useConversationData<ThreadData>(
    ready && chatId && !viewing ? '/api/conversations/' + encodeURIComponent(chatId) + '/replies' : undefined, spaces);
  const receiveReply = useEffectEvent((reply: ThreadData['replies'][number]) => {
    if (chatId === (reply.conversationId ?? reply.projectId)) chat.update(data => upsertReply(data, reply));
  });

  useEffect(() => {
    const initial = setTimeout(refresh, 0);
    let jobsTimer: ReturnType<typeof setTimeout> | undefined;
    const onHash = () => {
      setRoute(parseHash());
      setCurrentId(savedSpace());
    };
    window.addEventListener('hashchange', onHash);
    const off = subscribe((e) => {
      if (e.type === 'reply') return receiveReply(e.reply);
      if (e.type === 'job') {
        jobsTimer ??= setTimeout(() => {
          jobsTimer = undefined;
          refreshJobs().catch(() => refresh());
        }, 150);
        return;
      }
      clearTimeout(timer.current);
      timer.current = setTimeout(refresh, 150);
    }, refresh);
    return () => {
      clearTimeout(initial); clearTimeout(timer.current); clearTimeout(jobsTimer);
      off(); window.removeEventListener('hashchange', onHash);
    };
  }, [refresh, refreshJobs]);

  const owner = viewing?.projectId ?? chat.data?.projectId;
  const current = spaces.find(p => p.id === (owner ?? currentId)) ?? projects[0] ?? (chatId ? freeplay : undefined) ?? null;
  const conversations = useConversationData<ConversationSummary[]>(
    current ? '/api/projects/' + current.id + '/conversations' : undefined, spaces);
  const rememberSpace = useCallback((id: string) => {
    if (id && id !== freeplay?.id) localStorage.setItem('shizhenProject', id);
    if (id) sessionStorage.setItem('shizhenSpace', id);
    else sessionStorage.removeItem('shizhenSpace');
  }, [freeplay?.id]);
  const setCurrent = (id: string) => {
    rememberSpace(id);
    setCurrentId(id || localStorage.getItem('shizhenProject'));
  };
  const switchProject = (id: string) => {
    const previous = localStorage.getItem('shizhenProject');
    const target = id || projects.find(p => p.id === previous)?.id || projects[0]?.id || '';
    setCurrent(target);
    const saved = localStorage.getItem('conversation.' + target);
    const last = saved && parseHash(saved);
    const hasWork = last && last.view === 'work' && works.some(w => w.id === last.id && w.projectId === target);
    go(last && (last.view === 'chat' || hasWork) ? saved : '#/ws');
  };
  const projectId = current?.id;
  useEffect(() => {
    if (chatId && viewing) { location.replace('#/works/' + viewing.id); return; }
    if (chat.error instanceof ApiError && chat.error.status === 404) {
      if (projectId && localStorage.getItem('conversation.' + projectId) === '#/chat/' + chatId)
        localStorage.removeItem('conversation.' + projectId);
      if (projectId) rememberSpace(projectId);
      location.replace('#/ws');
      return;
    }
    if (!owner) return;
    localStorage.setItem('conversation.' + owner, (chatId ? '#/chat/' : '#/works/') + route.id);
    rememberSpace(owner);
  }, [chatId, viewing, chat.error, projectId, owner, route.id, rememberSpace]);
  const toast = useCallback((msg: string) => {
    setToasts((t) => [...t, msg]);
    setTimeout(() => setToasts((t) => t.slice(1)), 2600);
  }, []);

  return <Ctx.Provider value={{
    ready, error, freeplay, projects, materials, works, topics, jobs, currentId: projectId ?? null,
    current, setCurrent, switchProject, conversations, chat, route, refresh, toast, toasts,
  }}>{children}</Ctx.Provider>;
}
