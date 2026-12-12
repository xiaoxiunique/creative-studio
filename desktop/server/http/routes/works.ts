import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from '../../events';
import { newId } from '../../ids';
import { workDir } from '../../paths';
import { enqueue, getJob } from '../../production/jobs';
import { attachTake } from '../../production/produce';
import { applyManualEdit, reviseSegments, setCurrent } from '../../production/revise';
import { stores } from '../../store';
import type { Work } from '../../types';
import { createWorkFromTopic, generatePublish, generateTopics } from '../../writing';
import { body, HttpError, json, route, serveFile } from '../router';

function work(id: string): Work {
  const w = stores.works.get(id);
  if (!w) throw new HttpError(404, `未找到作品 ${id}`);
  return w;
}

export const workRoutes = [
  route('GET', '/api/projects/:id/topics', (_r, { id }) =>
    json(stores.topics.all().filter((t) => t.projectId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))),
  route('POST', '/api/projects/:id/topics', (_r, { id }) => {
    if (!stores.projects.get(id)) throw new HttpError(404, `未找到项目 ${id}`);
    return json(enqueue('topics', { projectId: id }, () => generateTopics(id).then(() => {})));
  }),
  route('POST', '/api/topics/:id/work', (_r, { id }) => {
    const t = stores.topics.get(id);
    if (!t) throw new HttpError(404, `未找到选题 ${id}`);
    return json(enqueue('script', { projectId: t.projectId }, async (log) => { const w = await createWorkFromTopic(id); log(`作品 ${w.id}`); }));
  }),
  route('GET', '/api/works', (_r, _p, url) => {
    const pid = url.searchParams.get('projectId');
    return json(stores.works.all().filter((w) => !pid || w.projectId === pid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(({ transcript, ...rest }) => rest));
  }),
  route('GET', '/api/works/:id', (_r, { id }) => json(work(id))),
  route('POST', '/api/works/:id/take', async (req, { id }) => {
    work(id);
    const form = await req.formData().catch(() => { throw new HttpError(400, '要用 multipart 上传'); });
    const file = form.get('file');
    const clientId = String(form.get('clientId') ?? '');
    if (!(file instanceof File) || !clientId) throw new HttpError(400, '缺少口播文件或 clientId');
    const { job } = await attachTake(id, new Uint8Array(await file.arrayBuffer()), file.name, clientId);
    return json(job);
  }),
  route('GET', '/api/works/:id/versions/:n/video', (req, { id, n }) => {
    const v = work(id).versions.find((x) => x.n === Number(n));
    if (!v?.video || !existsSync(v.video)) throw new HttpError(404, `未找到 v${n} 的成片`);
    return serveFile(v.video, req, 'video/mp4');
  }),
  route('POST', '/api/works/:id/comments', async (req, { id }) => {
    work(id);
    const b = await body<{ versionN: number; atSec: number; text: string }>(req);
    if (!b.text?.trim()) throw new HttpError(400, '批注不能是空的');
    const comment = { id: newId('cmt'), versionN: Number(b.versionN), atSec: Number(b.atSec), text: b.text.trim(), createdAt: new Date().toISOString() };
    stores.works.update(id, (w) => ({ ...w, comments: [...w.comments, comment] }));
    emit({ type: 'work', id });
    return json(comment);
  }),
  route('POST', '/api/works/:id/revise', async (req, { id }) => {
    work(id);
    const b = await body(req);
    return json(enqueue('revise', { workId: id }, (log) => reviseSegments(id, {
      versionN: Number(b.versionN), segmentIds: b.segmentIds ?? [], instruction: String(b.instruction ?? ''), agent: b.agent,
    }, { log }).then(() => {})));
  }),
  route('POST', '/api/works/:id/manual', async (req, { id }) => {
    work(id);
    const b = await body(req);
    return json(enqueue('revise', { workId: id }, (log) => applyManualEdit(id, { versionN: Number(b.versionN), segments: b.segments ?? [] }, { log }).then(() => {})));
  }),
  route('POST', '/api/works/:id/current', async (req, { id }) => {
    work(id);
    const b = await body(req);
    try { return json(setCurrent(id, Number(b.versionN))); } catch (e) { throw new HttpError(400, (e as Error).message); }
  }),
  route('GET', '/api/works/:id/publish', (_r, { id }) => {
    const w = work(id);
    const f = join(workDir(id), 'publish.json');
    if (!existsSync(f)) throw new HttpError(404, '还没准备过发布文案');
    const p = JSON.parse(readFileSync(f, 'utf8'));
    return json({ title: p.title, body: p.body, tags: p.tags, videoUrl: `/api/works/${w.id}/versions/${p.versionN}/video`, coverUrl: `/api/works/${w.id}/cover` });
  }),
  route('POST', '/api/works/:id/publish', (_r, { id }) => {
    work(id);
    return json(enqueue('publish', { workId: id }, () => generatePublish(id).then(() => {})));
  }),
  route('GET', '/api/works/:id/cover', (req, { id }) => {
    const f = join(workDir(id), 'publish.json');
    if (!existsSync(f)) throw new HttpError(404, '还没有封面');
    return serveFile(JSON.parse(readFileSync(f, 'utf8')).cover, req, 'image/jpeg');
  }),
  route('GET', '/api/jobs/:id', (_r, { id }) => {
    const j = getJob(id);
    if (!j) throw new HttpError(404, `未找到任务 ${id}`);
    return json(j);
  }),
];
