import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { MediaSize, Project, ProjectReply } from '../../server/types';

export type ChatReply = ProjectReply & { media?: Record<string, MediaSize> };
export type ThreadData = { projectId: string; replies: ChatReply[] };

// A later snapshot of the same reply replaces its content without moving the turn.
export function upsertReply(data: ThreadData, reply: ChatReply) {
  const index = data.replies.findIndex(r => r.id === reply.id || (reply.batchId && r.batchId === reply.batchId));
  if (index < 0) return { ...data, replies: [...data.replies, reply] };
  const previous = data.replies[index];
  if ((previous.revision ?? 0) > (reply.revision ?? 0) ||
    (previous.status === 'stopped' && reply.status === 'pending')) return data;
  return { ...data, replies: data.replies.with(index, { ...reply, media: reply.media ?? previous.media }) };
}

export type ConversationData<T> = {
  data?: T; error?: Error; retry(): void; update(change: (value: T) => T): void;
};

// The studio replaces its spaces snapshot after project/material events and reconnects.
// Keep visible messages during a refresh, but never carry them across routes.
export function useConversationData<T>(path: string | undefined, spaces: Project[]): ConversationData<T> {
  const [result, setResult] = useState<{ path?: string; data?: T; error?: Error }>({ path });
  // Replay changes received while the HTTP snapshot (including media probes) was in flight.
  const loading = useRef<{ path: string; changes: ((value: T) => T)[] } | null>(null);
  const [attempt, retry] = useState(0);
  if (result.path !== path) setResult({ path });
  useEffect(() => {
    if (!path) return;
    const request = { path, changes: [] as ((value: T) => T)[] };
    loading.current = request;
    api.get<T>(path).then(data => {
      if (loading.current !== request) return;
      loading.current = null;
      setResult({ path, data: request.changes.reduce((value, change) => change(value), data) });
    }).catch((error: Error) => {
      if (loading.current !== request) return;
      loading.current = null;
      setResult(prev => ({ ...prev, error }));
    });
    return () => { loading.current = null; };
  }, [path, spaces, attempt]);
  return {
    data: result.data, error: result.error, retry: () => retry(n => n + 1),
    update: change => {
      if (loading.current && loading.current.path === path) loading.current.changes.push(change);
      setResult(prev => prev.path === path && prev.data ? { path, data: change(prev.data) } : prev);
    },
  };
}
