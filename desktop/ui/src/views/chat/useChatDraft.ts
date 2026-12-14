import { useState } from 'react';
import type { Material } from '../../../../server/types';
import { newClientId } from '../../api';
import { uploadFiles } from '../uploadFiles';

export type Attachment = {
  key: string;
  material?: Material;
  file?: File;
  pending?: Promise<string | undefined>;
  progress?: number;
  error?: string;
};
type Draft = {
  text: string; files: Attachment[]; batchId?: string; error?: string;
  busy?: 'send' | 'start'; failed?: boolean;
};
const EMPTY: Draft = { text: '', files: [] };

// This hook stays mounted while viewing another chat, a material or a work.
// Async completions address the original conversation and file, not the current tab.
export function useChatDraft(id: string) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[id] ?? EMPTY;
  const update = (patch: Partial<Draft> | ((prev: Draft) => Partial<Draft>)) => {
    setDrafts(all => {
      const prev = all[id] ?? EMPTY;
      return { ...all, [id]: { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) } };
    });
  };
  const edit = (changes: Partial<Draft>) => update({ ...changes, batchId: undefined, error: undefined, failed: false });
  const upload = (projectId: string, file: File, key = newClientId()): Attachment => {
    const patch = (fields: Partial<Attachment>) => update(prev => ({
      files: prev.files.map(item => item.key === key ? { ...item, ...fields } : item),
    }));
    const pending = uploadFiles([file], projectId, () => ({ clientId: key, progress: progress => patch({ progress }) }))
      .then(([material]) => {
        patch({ material, pending: undefined, file: undefined, progress: undefined });
        return material.id;
      }).catch((e: Error) => {
        patch({ error: e.message, pending: undefined, progress: undefined });
        return undefined;
      });
    return { key, file, pending, progress: 0 };
  };
  const add = (projectId: string, files: File[]) => {
    const added = files.map(file => upload(projectId, file));
    update(prev => ({ files: [...prev.files, ...added], batchId: undefined, failed: false, error: undefined }));
  };
  const retry = (projectId: string, item: Attachment) => {
    if (!item.file) return;
    const next = upload(projectId, item.file, item.key);
    update(prev => ({ files: prev.files.map(f => f.key === item.key ? next : f) }));
  };
  const prepare = (projectId: string) => {
    const files = draft.files.map(f => f.error && f.file ? upload(projectId, f.file, f.key) : f);
    const batchId = draft.batchId ?? newClientId();
    update({ busy: 'send', files, batchId, failed: false, error: undefined });
    return { batchId, ready: Promise.all(files.map(f => f.material?.id ?? f.pending)) };
  };
  return { draft, edit, update, add, retry, prepare, clear: () => edit(EMPTY) };
}
