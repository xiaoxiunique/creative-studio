import { useRef, useState } from 'react';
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
type Outgoing = { text: string; files: Attachment[]; batchId: string; attachmentIds?: string[]; failed?: boolean };
type Draft = {
  text: string; files: Attachment[]; error?: string;
  busy?: 'start'; restored?: string; outgoing: Outgoing[];
};
const EMPTY: Draft = { text: '', files: [], outgoing: [] };

// This hook stays mounted while viewing another chat, a material or a work.
// Async completions address the original conversation and file, not the current tab.
export function useChatDraft(id: string) {
  const tails = useRef(new Map<string, Promise<void>>());
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[id] ?? EMPTY;
  const update = (patch: Partial<Draft> | ((prev: Draft) => Partial<Draft>)) => {
    setDrafts(all => {
      const prev = all[id] ?? EMPTY;
      return { ...all, [id]: { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) } };
    });
  };
  const edit = (changes: Partial<Draft>) => update(prev => ({
    ...changes, error: undefined, restored: undefined,
    outgoing: prev.outgoing.filter(o => o.batchId !== prev.restored),
  }));
  const upload = (projectId: string, file: File, key = newClientId()): Attachment => {
    const patch = (fields: Partial<Attachment>) => update(prev => {
      const apply = (item: Attachment) => item.key === key ? { ...item, ...fields } : item;
      return { files: prev.files.map(apply), outgoing: prev.outgoing.map(o => ({ ...o, files: o.files.map(apply) })) };
    });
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
    edit({ files: [...draft.files, ...added] });
  };
  const retry = (projectId: string, item: Attachment) => {
    if (!item.file) return;
    const next = upload(projectId, item.file, item.key);
    update(prev => ({ files: prev.files.map(f => f.key === item.key ? next : f) }));
  };
  const send = (projectId: string, post: (batchId: string, text: string, ids: string[]) => Promise<void>, retry?: Outgoing) => {
    const { text, files } = retry ?? draft;
    if (!text.trim() && !files.length) return;
    const batchId = retry?.batchId ?? draft.restored ?? newClientId();
    const batch = { text: text.trim(), batchId, attachmentIds: retry?.attachmentIds,
      files: files.map(f => f.error && f.file ? upload(projectId, f.file, f.key) : f) };
    update(prev => ({
      ...((!retry || prev.restored === batchId) && { files: [], text: '', restored: undefined }), error: undefined,
      outgoing: [...prev.outgoing.filter(o => o.batchId !== batchId), batch],
    }));
    // Serialize uploads/receipts, not generation. A slow upload must not let the next message overtake it.
    const previous = tails.current.get(id);
    const task = (async () => {
      await previous;
      try {
        const ids = batch.attachmentIds ?? await Promise.all(batch.files.map(f => f.material?.id ?? f.pending));
        if (!ids.every(key => key !== undefined)) throw new Error();
        await post(batchId, batch.text, ids);
        update(prev => ({ outgoing: prev.outgoing.filter(o => o.batchId !== batchId) }));
      } catch (e) {
        update(prev => {
          // Restore a failed upload for editing, without overwriting a newer draft.
          const failed = prev.outgoing.find(o => o.batchId === batchId);
          const restore = failed && !prev.text && !prev.files.length;
          return {
            ...(restore && { text: failed.text, files: failed.files, restored: batchId }),
            error: (e as Error).message,
            outgoing: prev.outgoing.map(o => o === failed ? { ...o, failed: true } : o),
          };
        });
      }
    })();
    tails.current.set(id, task);
    void task.finally(() => { if (tails.current.get(id) === task) tails.current.delete(id); });
  };
  return { draft, edit, update, add, retry, send };
}
