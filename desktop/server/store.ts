import { closeDatabase, database, type Table } from './db';
import type { Comment, Job, Material, Project, Topic, Version, Work } from './types';

export function transaction<T>(fn: () => T): T {
  return database().transaction(fn).immediate();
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

class Works extends ProjectItems<Work> {
  protected select(clause: string, ...params: string[]): Work[] {
    // Keep the desktop and phone response shape without an extra query per work.
    return database().query<{ data: string; versions: string; comments: string }, string[]>(`
      SELECT data,
        (SELECT json_group_array(json(v.data) ORDER BY n) FROM versions v WHERE v.work_id = works.id) AS versions,
        (SELECT json_group_array(json(c.data) ORDER BY c.seq) FROM comments c WHERE c.work_id = works.id) AS comments
      FROM works ${clause}`).all(...params).map(row => ({
        ...JSON.parse(row.data), versions: JSON.parse(row.versions), comments: JSON.parse(row.comments),
      }));
  }

  put(work: Work) {
    return transaction(() => {
      const { versions, comments, ...meta } = work;
      database().query('INSERT INTO works(data) VALUES (?)').run(JSON.stringify(meta));
      for (const v of versions) this.insertVersion(work.id, v);
      for (const c of comments) this.addComment(work.id, c);
      return work;
    });
  }

  update(id: string, fn: (work: Work) => Work) {
    return transaction(() => {
      const work = this.get(id);
      if (!work) throw new Error('未找到作品 ' + id);
      const next = fn(work);
      const { versions, comments, ...meta } = next;
      if (meta.id !== id || versions !== work.versions || comments !== work.comments) throw new Error('版本和批注请单独追加');
      database().query('UPDATE works SET data = ? WHERE id = ?').run(JSON.stringify(meta), id);
      return next;
    });
  }

  version(id: string, n: number): Version | undefined {
    const row = database().query<{ data: string }, [string, number]>('SELECT data FROM versions WHERE work_id = ? AND n = ?').get(id, n);
    return row ? JSON.parse(row.data) : undefined;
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
}

class Jobs extends Collection<Job> {
  active() { return this.select("WHERE status IN ('queued','running') ORDER BY seq"); }

  latestProduce(id: string): Job | undefined {
    return this.select("WHERE work_id = ? AND kind = 'produce' AND json_extract(data, '$.videoAction') IS NULL ORDER BY seq DESC LIMIT 1", id)[0];
  }

  latestForWork(id: string): Job | undefined {
    return this.select('WHERE work_id = ? ORDER BY seq DESC LIMIT 1', id)[0];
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
