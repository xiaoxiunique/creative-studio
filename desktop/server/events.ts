import { afterCommit } from './store';
import type { StudioEvent } from './types';

const listeners = new Set<(e: StudioEvent) => void>();

export function onEvent(listener: (e: StudioEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emit(e: StudioEvent): void {
  afterCommit(() => {
    for (const l of listeners) {
      try { l(e); } catch (err) { console.error('事件处理出错', err); }
    }
  });
}
