import { constants, copyFileSync, rmSync } from 'node:fs';
import { extname, join } from 'node:path';
import { stopSpeech } from './media/speech';
import { database } from './db';
import { emit } from './events';
import { freeplay } from './freeplay';
import { HttpError } from './http/router';
import { newId } from './ids';
import { materialPath, versionLinks } from './materials';
import { materialDir, workDir } from './paths';
import { stores, transaction } from './store';
import { contentKey, pendingMaterial } from './understanding';
import type { Work } from './types';

function idle(w: Work) {
  if (stores.jobs.active().some(j => j.workId === w.id || j.projectId === w.projectId) ||
    database().query("SELECT 1 FROM publications WHERE work_id=? AND status IN ('queued','publishing','uncertain')").get(w.id))
    throw new HttpError(409, '请先结束项目中的任务并核对发布状态');
}

function removeWork(w: Work) {
  idle(w);
  const db = database();
  db.query('DELETE FROM jobs WHERE work_id=?').run(w.id);
  db.query('DELETE FROM publications WHERE work_id=?').run(w.id);
  db.query("DELETE FROM project_replies WHERE json_extract(data,'$.workId')=?").run(w.id);
  // 作品自己当对话时，普通聊天也挂在对话 ID 上，随作品一起删。
  db.query('DELETE FROM project_replies WHERE conversation_id=?').run(w.id);
  stores.works.remove(w.id);
  if (w.topicId && !stores.works.all().some(item => item.topicId === w.topicId)) stores.topics.remove(w.topicId);
}

function cleanup(w: Work) {
  void stopSpeech(w.id);
  if (/^wrk_[a-z0-9]+$/.test(w.id)) rmSync(workDir(w.id), { recursive: true, force: true });
  emit({ type: 'work', id: w.id });
}

export function deleteWork(w: Work) {
  transaction(() => removeWork(w));
  cleanup(w);
}

export function deleteProject(id: string) {
  if (!stores.projects.get(id)) throw new HttpError(404, '项目不存在');
  if (stores.jobs.active().some(j => j.projectId === id)) throw new HttpError(409, '项目仍有任务');
  const works = stores.works.forProject(id);
  const target = freeplay().id;
  transaction(() => {
    works.forEach(removeWork);
    for (const m of stores.materials.forProject(id)) stores.materials.put({ ...m, projectId: target });
    for (const t of stores.topics.forProject(id)) stores.topics.remove(t.id);
    database().query('DELETE FROM jobs WHERE project_id=?').run(id);
    database().query('DELETE FROM project_replies WHERE project_id=?').run(id);
    database().query('DELETE FROM idea_conversations WHERE project_id=?').run(id);
    database().query("DELETE FROM material_groups WHERE instr(scope, ? || ':')=1").run(id);
    stores.projects.remove(id);
  });
  works.forEach(cleanup);
  emit({ type: 'project', id });
}

function references(w: Work) {
  return [...(w.materialIds ?? []), ...w.versions.flatMap(v => versionLinks(v).map(l => l.materialId)),
    ...stores.works.conversation(w.id).flatMap(t => t.materialIds ?? [])];
}

export function moveWork(w: Work, projectId: string) {
  if (w.projectId !== freeplay().id || typeof projectId !== 'string' || !stores.projects.get(projectId))
    throw new HttpError(400, '请将路人作品转入已有项目');
  idle(w);
  const shared = new Set([...stores.works.forProject(w.projectId).filter(x => x.id !== w.id).flatMap(references),
    ...stores.topics.forProject(w.projectId).flatMap(t => t.materialIds)]);
  const copies: string[] = [];
  try {
    transaction(() => {
      const mapping = new Map<string, string>();
      for (const id of new Set(references(w))) {
        const m = stores.materials.get(id);
        if (!m || m.projectId !== w.projectId) throw new HttpError(409, '引用素材不在路人模式中');
        if (!shared.has(id)) {
          stores.materials.put({ ...m, projectId });
          continue;
        }
        const next = newId('mat');
        const file = m.file ? next + extname(m.file) : undefined;
        if (file) {
          const path = join(materialDir(), file);
          copyFileSync(materialPath(m), path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
          copies.push(path);
        }
        const copy = { ...m, id: next, file, projectId, clientId: undefined };
        // 文件克隆的 inode 不同，但内容和用户校订不变。进行中的副本需要独立排队。
        if (copy.understandingKey) copy.understandingKey = contentKey(copy);
        if (copy.stage === 'working' || copy.stage === 'pending') {
          stores.materials.put(pendingMaterial(copy));
          emit({ type: 'material', id: next });
        } else stores.materials.put(copy);
        mapping.set(id, next);
      }
      const replace = (ids?: string[]) => ids?.map(id => mapping.get(id) ?? id);
      stores.works.update(w.id, item => ({ ...item, projectId, topicId: null, preparedVersion: undefined,
        materialIds: replace(item.materialIds) }));
      const db = database();
      if (mapping.size) {
        for (const v of w.versions) {
          v.materialIds = replace(v.materialIds);
          if (v.motion) v.motion.images = replace(v.motion.images)!;
          for (const s of v.edit.segments) {
            for (const obj of [...s.overlays, ...(s.original ? [s.original] : [])])
              obj.materialId = mapping.get(obj.materialId) ?? obj.materialId;
          }
          db.query('UPDATE versions SET data=? WHERE work_id=? AND n=?').run(JSON.stringify(v), w.id, v.n);
        }
        for (const { seq, ...t } of stores.works.conversation(w.id)) {
          t.materialIds = replace(t.materialIds);
          db.query('UPDATE conversation_turns SET data=? WHERE seq=?').run(JSON.stringify(t), seq);
        }
      }
      db.query("UPDATE jobs SET data=json_set(data,'$.projectId',?) WHERE work_id=?").run(projectId, w.id);
      db.query("DELETE FROM project_replies WHERE json_extract(data,'$.workId')=?").run(w.id);
    });
  } catch (e) {
    copies.forEach(file => rmSync(file, { force: true }));
    throw e;
  }
  emit({ type: 'work', id: w.id });
}
