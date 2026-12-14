import { useEffect, useState } from 'react';
import { api } from './api';
import type { MediaSize, Project, ProjectReply } from '../../server/types';

export type ChatReply = ProjectReply & { media?: Record<string, MediaSize> };
export type ThreadData = { projectId: string; replies: ChatReply[] };

// A later snapshot of the same reply replaces its content without moving the turn.
export function upsertReply(data: ThreadData, reply: ChatReply) {
  const index = data.replies.findIndex(r => r.id === reply.id || (reply.batchId && r.batchId === reply.batchId));
  return { ...data, replies: index < 0 ? [...data.replies, reply] : data.replies.with(index, { ...data.replies[index], ...reply }) };
}

export type ConversationData<T> = {
  data?: T; error?: Error; retry(): void; update(change: (value: T) => T): void;
};

// The studio replaces its spaces snapshot after project/material events and reconnects.
// Keep visible messages during a refresh, but never carry them across routes.
export function useConversationData<T>(path: string | undefined, spaces: Project[]): ConversationData<T> {
  const [result, setResult] = useState<{ path?: string; data?: T; error?: Error }>({ path });
  const [attempt, retry] = useState(0);
  if (result.path !== path) setResult({ path });
  useEffect(() => {
    if (!path) return;
    let active = true;
    api.get<T>(path).then(data => {
      if (active) setResult({ path, data });
    }).catch((error: Error) => {
      if (active) setResult(prev => ({ ...prev, error }));
    });
    return () => { active = false; };
  }, [path, spaces, attempt]);
  return {
    data: result.data, error: result.error, retry: () => retry(n => n + 1),
    update: change => setResult(prev => prev.path === path && prev.data ? { path, data: change(prev.data) } : prev),
  };
}
