import { api, newClientId } from '../api';
import type { Material, MaterialKind } from '../../../server/types';

function kindFromFile(f: File): MaterialKind {
  if (f.type.startsWith('image/')) return 'screenshot';
  if (f.type.startsWith('video/')) return 'video';
  if (f.type.startsWith('audio/')) return 'voice';
  // Use file-backed notes on the wire: older iOS clients decode a closed MaterialKind enum.
  return 'note';
}

export async function uploadFiles(files: FileList | File[], projectId: string | null) {
  const added: Material[] = [];
  for (const f of Array.from(files)) {
    const form = new FormData();
    form.set('file', f); form.set('kind', kindFromFile(f)); form.set('clientId', newClientId());
    form.set('capturedAt', new Date(f.lastModified || Date.now()).toISOString());
    if (projectId) form.set('projectId', projectId);
    added.push(await api.upload<Material>('/api/materials', form));
  }
  return added;
}
