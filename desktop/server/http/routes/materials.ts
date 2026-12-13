import { existsSync } from 'node:fs';
import { getMaterialGroups, organizeMaterialGroups } from '../../materialGroups';
import { listMaterials, materialPath, materialUsages, saveMaterialFile, saveMaterialText } from '../../materials';
import { stores } from '../../store';
import type { MaterialKind } from '../../types';
import { body, HttpError, json, route, serveFile } from '../router';

const KINDS: MaterialKind[] = ['photo', 'screenshot', 'video', 'voice', 'note', 'link'];

export const materialRoutes = [
  route('GET', '/api/materials', (_r, _p, url) => json(listMaterials(url.searchParams.get('projectId') ?? undefined))),
  route('GET', '/api/materials/groups', (_r, _p, url) => json(getMaterialGroups({
    projectId: url.searchParams.get('projectId') ?? undefined,
    tzOffset: url.searchParams.get('tzOffset'),
  }))),
  route('POST', '/api/materials/organize', async (req) => {
    const b = await body<{ projectId?: string; tzOffset?: number; force?: boolean }>(req).catch(() => ({}));
    return json(await organizeMaterialGroups({
      projectId: b.projectId || undefined,
      tzOffset: b.tzOffset,
      force: Boolean(b.force),
    }));
  }),
  route('POST', '/api/materials', async (req) => {
    const form = await req.formData().catch(() => { throw new HttpError(400, '要用 multipart 上传'); });
    const file = form.get('file');
    const kind = String(form.get('kind') ?? '') as MaterialKind;
    const clientId = String(form.get('clientId') ?? '');
    if (!(file instanceof File)) throw new HttpError(400, '缺少文件');
    if (!KINDS.includes(kind)) throw new HttpError(400, `不认识的素材类型：${kind}`);
    if (!clientId) throw new HttpError(400, '缺少 clientId');
    const { material } = await saveMaterialFile({
      bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name, kind, clientId,
      projectId: (form.get('projectId') as string) || null, capturedAt: String(form.get('capturedAt') ?? new Date().toISOString()),
    });
    return json(material);
  }),
  route('POST', '/api/materials/text', async (req) => {
    const b = await body(req);
    if (!['note', 'link', 'voice'].includes(b.kind)) throw new HttpError(400, `不认识的素材类型：${b.kind}`);
    if (!b.text?.trim() || !b.clientId) throw new HttpError(400, '缺少内容或 clientId');
    return json(saveMaterialText({ kind: b.kind, text: b.text, projectId: b.projectId ?? null,
      capturedAt: b.capturedAt ?? new Date().toISOString(), clientId: b.clientId }).material);
  }),
  route('GET', '/api/materials/:id/file', (req, { id }) => {
    const m = stores.materials.get(id);
    if (!m?.file || !existsSync(materialPath(m))) throw new HttpError(404, `未找到素材文件 ${id}`);
    return serveFile(materialPath(m), req);
  }),
  route('GET', '/api/materials/:id/usages', (_r, { id }) => json(materialUsages(id))),
];
