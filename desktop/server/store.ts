import { closeDatabase, database, type Table } from './db';
import type { Comment, ConversationTurn, Job, Material, Project, Topic, Version, Work } from './types';

let effects: (() => void)[] | undefined;

export function afterCommit(run: () => void) {
  if (effects) effects.push(run);
  else run();
}

// Nested sqlite savepoints share the outer commit, but rollback discards
// only the events and workers scheduled since that savepoint.
export function transaction<T>(fn: () => T): T {
  const outer = effects;
  const queue = effects ??= [];
  const mark = queue.length;
  let result: T;
  try {
    result = database().transaction(fn).immediate();
  } catch (error) {
    queue.length = mark;
    throw error;
  } finally {
    effects = outer;
  }
  if (!outer) for (const run of queue) run();
  return result;
}

class Collection<T extends { id: string }> {
  constructor(private readonly table: Table) {}

  protected select(clause: string, ...params: string[]): T[] {
    return database().query<{ data: string }, string[]>(`SELECT data FROM ${this.table} ${clause}`)
      .all(...params).map(row => JSON.parse(row.data));
  }

  all(): T[] { return this.select('ORDER BY seq'); }
  get(id: string): T | undefined { return this.select('WHERE id = ?', id)[0]; }

  put(item: T): T {
    database().query(`INSERT INTO ${this.table}(data) VALUES (?)
      ON CONFLICT(id) DO UPDATE SET data = excluded.data`).run(JSON.stringify(item));
    return item;
  }

  update(id: string, fn: (item: T) => T): T {
    return transaction(() => {
      const current = this.get(id);
      if (!current) throw new Error(`未找到 ${this.table}/${id}`);
      const next = fn(current);
      if (next.id !== id) throw new Error('更新时不能改变记录 ID');
      return this.put(next);
    });
  }

  remove(id: string) {
    database().query(`DELETE FROM ${this.table} WHERE id = ?`).run(id);
  }
}

class ProjectItems<T extends Material | Topic | Work> extends Collection<T> {
  forProject(id?: string) {
    return id ? this.select('WHERE project_id = ? ORDER BY seq', id) : this.all();
  }
}

class Materials extends ProjectItems<Material> {
  byClient(id: string): Material | undefined { return this.select('WHERE client_id = ?', id)[0]; }
}

function workData({ versions, comments, creation, ...meta }: Work) {
  return JSON.stringify({ ...meta, creation: creation && { ...creation, turns: undefined } });
}

class Works extends ProjectItems<Work> {
  /** 对话里的作品：开工自这条对话的，加上把作品本身当对话的旧作品。 */
  forConversation(id: string) {
    return this.select(`WHERE json_extract(data, '$.conversationId') = ?
      OR (json_extract(data, '$.conversationId') IS NULL AND id = ?) ORDER BY seq`, id, id);
  }

  detachConversation(id: string) {
    database().query(`UPDATE works SET data = json_set(data, '$.conversationId', NULL)
      WHERE json_extract(data, '$.conversationId') = ?`).run(id);
  }

  protected select(clause: string, ...params: string[]): Work[] {
    // Keep the desktop and phone response shape without an extra query per work.
    return database().query<{ data: string; versions: string; comments: string }, string[]>(`
      SELECT CASE WHEN json_type(data, '$.creation') = 'object' THEN
        json_set(data, '$.creation.turns', (SELECT json_group_array(json(t.data) ORDER BY t.seq)
          FROM conversation_turns t WHERE t.work_id = works.id AND json_type(t.data, '$.versionN') IS NULL))
        ELSE data END AS data,
        (SELECT json_group_array(json(v.data) ORDER BY n) FROM versions v WHERE v.work_id = works.id) AS versions,
        (SELECT json_group_array(json(c.data) ORDER BY c.seq) FROM comments c WHERE c.work_id = works.id) AS comments
      FROM works ${clause}`).all(...params).map(row => ({
        ...JSON.parse(row.data), versions: JSON.parse(row.versions), comments: JSON.parse(row.comments),
      }));
  }

  put(work: Work) {
    return transaction(() => {
      database().query('INSERT INTO works(data) VALUES (?)').run(workData(work));
      for (const v of work.versions) this.insertVersion(work.id, v);
      for (const c of work.comments) this.addComment(work.id, c);
      for (const t of work.creation?.turns ?? []) this.addTurn(work.id, t);
      return work;
    });
  }

  update(id: string, fn: (work: Work) => Work) {
    return transaction(() => {
      const work = this.get(id);
      if (!work) throw new Error('未找到作品 ' + id);
      const next = fn(work);
      if (next.id !== id || next.versions !== work.versions || next.comments !== work.comments) throw new Error('版本和批注请单独追加');
      database().query('UPDATE works SET data = ? WHERE id = ?').run(workData(next), id);
      return next;
    });
  }

  version(id: string, n: number): Version | undefined {
    const row = database().query<{ data: string }, [string, number]>('SELECT data FROM versions WHERE work_id = ? AND n = ?').get(id, n);
    return row ? JSON.parse(row.data) : undefined;
  }

  finishSpeech(id: string, n: number, video: string, lines: (string | undefined)[]) {
    const v = this.version(id, n);
    if (!v || v.video !== video || !v.edit.segments.some(s => s.speechPending)) return false;
    v.edit.segments.forEach((s, i) => {
      s.speech = lines[i];
      delete s.speechPending;
    });
    return database().query('UPDATE versions SET data = ? WHERE work_id = ? AND n = ?')
      .run(JSON.stringify(v), id, n).changes > 0;
  }

  private insertVersion(id: string, version: Version) {
    database().query('INSERT INTO versions(work_id, n, data) VALUES (?, ?, ?)').run(id, version.n, JSON.stringify(version));
  }

  appendVersion(id: string, version: Version) {
    transaction(() => {
      this.insertVersion(id, version);
      database().query("UPDATE works SET data = json_set(data, '$.currentVersion', ?) WHERE id = ?").run(version.n, id);
    });
  }

  addComment(id: string, comment: Comment) {
    database().query('INSERT INTO comments(work_id, data) VALUES (?, ?)').run(id, JSON.stringify(comment));
  }

  addTurn(id: string, turn: ConversationTurn, legacyKey?: string) {
    return database().query(`INSERT INTO conversation_turns(work_id, data, legacy_key)
      VALUES (?, ?, ?) ON CONFLICT(work_id, legacy_key) DO NOTHING`)
      .run(id, JSON.stringify({ createdAt: new Date().toISOString(), ...turn }), legacyKey ?? null).changes;
  }

  conversation(id: string, limit = -1) {
    return database().query<{ seq: number; data: string }, [string, number]>(
      'SELECT seq, data FROM conversation_turns WHERE work_id = ? ORDER BY seq DESC LIMIT ?')
      .all(id, limit).reverse().map(({ seq, data }) => ({ ...JSON.parse(data) as ConversationTurn, seq }));
  }
}

class Jobs extends Collection<Job> {
  active() { return this.select("WHERE status IN ('queued','running') ORDER BY seq"); }

  interrupted() { return this.select("WHERE status = 'interrupted' ORDER BY seq"); }

  latestProduce(id: string): Job | undefined {
    return this.select("WHERE work_id = ? AND kind = 'produce' AND json_extract(data, '$.videoAction') IS NULL ORDER BY seq DESC LIMIT 1", id)[0];
  }

  byBatch(workId: string, batchId: string) {
    return this.select("WHERE work_id=? AND json_extract(data, '$.batchId')=? LIMIT 1", workId, batchId)[0];
  }

  latestForWork(id: string): Job | undefined {
    return this.select('WHERE work_id = ? ORDER BY seq DESC LIMIT 1', id)[0];
  }

  latestFilm(id: string): Job | undefined {
    return this.select("WHERE work_id = ? AND kind = 'produce' AND json_extract(data, '$.videoAction') = 'film' ORDER BY seq DESC LIMIT 1", id)[0];
  }

  latestByTarget() {
    return this.select(`WHERE seq IN (
      SELECT max(seq) FROM jobs WHERE coalesce(work_id, project_id) IS NOT NULL
      GROUP BY coalesce(work_id, project_id)
    ) ORDER BY seq`);
  }
}

export const stores = {
  projects: new Collection<Project>('projects'),
  materials: new Materials('materials'),
  topics: new ProjectItems<Topic>('topics'),
  works: new Works('works'),
  jobs: new Jobs('jobs'),
};

export const resetStoresForTest = closeDatabase;
