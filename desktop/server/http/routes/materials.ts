import { emit } from '../../events';
import { creativeSpace } from '../../freeplay';
import { existsSync, rmSync } from 'node:fs';
import { getMaterialGroups, organizeMaterialGroups } from '../../materialGroups';
import { listMaterials, materialPath, materialUsages, saveMaterialFile, saveMaterialText } from '../../materials';
import { contentKey, pendingMaterial } from '../../understanding';
import { stores } from '../../store';
import type { MaterialKind } from '../../types';
import { body, HttpError, json, route, serveFile } from '../router';

const KINDS: MaterialKind[] = ['photo', 'screenshot', 'video', 'voice', 'note', 'link'];

function editable(id: string, moving: boolean) {
  const m = stores.materials.get(id);
  if (!m) throw new HttpError(404, '素材不存在');
  if (moving && (materialUsages(id).length || stores.works.all().some(w => w.materialIds?.includes(id)) ||
    stores.topics.all().some(t => t.materialIds.includes(id)) || stores.jobs.active().some(j => j.projectId === m.projectId)))
    throw new HttpError(409, '素材正在使用或已被作品、选题引用，不能移走或删除');
  return m;
}

export const materialRoutes = [
  route('GET', '/api/materials', (_r, _p, url) => json(listMaterials(url.searchParams.get('projectId') ?? undefined))),
  route('GET', '/api/materials/groups', (_r, _p, url) => json(getMaterialGroups({
    projectId: url.searchParams.get('projectId') ?? undefined,
    tzOffset: url.searchParams.get('tzOffset'),
  }))),
  route('POST', '/api/materials/organize', async (req) => {
    type Organize = { projectId?: string; tzOffset?: number; force?: boolean };
    const b = await body<Organize>(req);
    if (typeof b?.projectId !== 'string' || !b.projectId.trim() ||
        (b.force != null && typeof b.force !== 'boolean') ||
        (b.tzOffset != null && !Number.isInteger(b.tzOffset))) throw new HttpError(400, '请提供项目和有效的整理选项');
    return json(await organizeMaterialGroups({
      projectId: b.projectId,
      tzOffset: b.tzOffset,
      force: Boolean(b.force),
    }));
  }),
  route('PATCH', '/api/materials/:id', async (req, { id }) => {
    const { filename, projectId, text, understanding, retry } = await body(req);
    if (filename !== undefined && (typeof filename !== 'string' || !filename.trim() || filename.length > 255 || /[\/\\]/.test(filename)))
      throw new HttpError(400, '请填写有效的素材名');
    if (projectId !== undefined && (typeof projectId !== 'string' || !creativeSpace(projectId))) throw new HttpError(400, '未找到目标项目');
    const m = editable(id, projectId !== undefined);
    if (text !== undefined && (typeof text !== 'string' || !text.trim() || text.length > 50000))
      throw new HttpError(400, '文字需在 1–50000 字以内');
    let updated: typeof m = { ...m, text: text?.trim() ?? m.text, filename: filename?.trim() ?? m.filename, projectId: projectId ?? m.projectId };
    if (updated.text !== m.text || (retry === true && m.stage === 'failed')) updated = pendingMaterial(updated);
    if (understanding !== undefined) {
      if (typeof understanding !== 'string' || !understanding.trim()) throw new HttpError(400, '请填写素材理解');
      updated = { ...updated, stage: 'ready', understanding: understanding.trim(),
        understandingKey: contentKey(updated), understandingError: undefined };
    }
    stores.materials.put(updated);
    emit({ type: 'material', id });
    return json(updated);
  }),
  route('DELETE', '/api/materials/:id', (_req, { id }) => {
    const m = editable(id, true);
    stores.materials.remove(id);
    if (m.file) rmSync(materialPath(m), { force: true });
    emit({ type: 'material', id });
    return json({ ok: true });
  }),
  route('POST', '/api/materials', async (req) => {
    const form = await req.formData().catch(() => { throw new HttpError(400, '要用 multipart 上传'); });
    const file = form.get('file');
    // File-backed notes keep the wire format readable by existing phone clients.
    const kind = form.get('kind') === 'document' ? 'note' : String(form.get('kind') ?? '') as MaterialKind;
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
    const response = serveFile(materialPath(m), req);
    if (m.kind === 'note') response.headers.set('Content-Disposition', 'attachment');
    return response;
  }),
  route('GET', '/api/materials/:id/usages', (_r, { id }) => json(materialUsages(id))),
];
