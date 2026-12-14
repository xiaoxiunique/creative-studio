import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { dataFile } from './paths';

const tables = ['projects', 'materials', 'topics', 'works', 'jobs'] as const;
export type Table = typeof tables[number];

// Each record keeps its API shape. Generated columns index fields without a second source of truth.
function initialSchema(db: Database) {
  for (const table of tables) {
    db.run(`CREATE TABLE ${table} (
      seq INTEGER PRIMARY KEY,
      data TEXT NOT NULL CHECK(json_valid(data)),
      id TEXT AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE
        CHECK(json_type(data, '$.id') = 'text' AND length(id) > 0)
    )`);
  }
  for (const table of ['materials', 'topics', 'works', 'jobs']) {
    db.run(`ALTER TABLE ${table} ADD COLUMN project_id TEXT AS (json_extract(data, '$.projectId'))`);
    db.run(`CREATE INDEX ${table}_project ON ${table}(project_id, seq)`);
  }
  db.exec(`
    ALTER TABLE materials ADD COLUMN client_id TEXT AS (json_extract(data, '$.clientId'));
    CREATE UNIQUE INDEX materials_client ON materials(client_id);
    ALTER TABLE jobs ADD COLUMN work_id TEXT AS (json_extract(data, '$.workId'));
    ALTER TABLE jobs ADD COLUMN status TEXT AS (json_extract(data, '$.status'));
    ALTER TABLE jobs ADD COLUMN kind TEXT AS (json_extract(data, '$.kind'));
    CREATE INDEX jobs_work ON jobs(work_id, kind, seq);
    CREATE INDEX jobs_active ON jobs(status, work_id, project_id);
    CREATE INDEX jobs_target ON jobs(coalesce(work_id, project_id), seq);
  `);

  // Plain INSERT rejects duplicate IDs. Never change or delete the original JSON files.
  for (const table of tables) {
    const file = dataFile(table + '.json');
    if (!existsSync(file)) continue;
    try {
      const records = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(records)) throw new Error('应为数组');
      const insert = db.prepare(`INSERT INTO ${table}(data) VALUES (?)`);
      for (const record of records) insert.run(JSON.stringify(record));
    } catch (e) {
      throw new Error(`导入 ${table}.json 失败：${(e as Error).message}`);
    }
  }
}

function workHistory(db: Database) {
  db.exec(`
    CREATE TABLE versions (
      work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
      n INTEGER NOT NULL CHECK(n > 0),
      data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data, '$.n') = n),
      PRIMARY KEY(work_id, n)
    );
    CREATE TABLE comments (
      seq INTEGER PRIMARY KEY,
      work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
      data TEXT NOT NULL CHECK(json_valid(data)),
      id TEXT AS (json_extract(data, '$.id')) NOT NULL,
      UNIQUE(work_id, id)
    );
    CREATE INDEX comments_order ON comments(work_id, seq);
    INSERT INTO versions(work_id, n, data)
      SELECT w.id, json_extract(v.value, '$.n'), v.value FROM works w, json_each(w.data, '$.versions') v;
    INSERT INTO comments(work_id, data)
      SELECT w.id, c.value FROM works w, json_each(w.data, '$.comments') c ORDER BY w.seq, c.key;
    UPDATE works SET data = json_remove(data, '$.versions', '$.comments');
    CREATE TABLE render_checkpoints (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      data TEXT NOT NULL CHECK(json_valid(data))
    );
  `);
}

function materialIndex(db: Database) {
  db.run(`CREATE TABLE material_scans (
    material_id TEXT PRIMARY KEY REFERENCES materials(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data))
  )`);
}

function conversationStore(db: Database) {
  db.exec(`
    CREATE TABLE conversation_turns (
      seq INTEGER PRIMARY KEY,
      work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
      data TEXT NOT NULL CHECK(json_valid(data)),
      legacy_key TEXT,
      UNIQUE(work_id, legacy_key)
    );
    CREATE INDEX conversation_order ON conversation_turns(work_id, seq);
    INSERT INTO conversation_turns(work_id, data)
      SELECT w.id, t.value FROM works w, json_each(w.data, '$.creation.turns') t
      WHERE t.type = 'object' ORDER BY w.seq, t.key;
    UPDATE works SET data = json_remove(data, '$.creation.turns')
      WHERE json_type(data, '$.creation.turns') IS NOT NULL;
  `);
}

/** Per-account browser partitions stay in Electron; only the account row and publish history live here. */
function accountsAndPublications(db: Database) {
  db.exec(`
    CREATE TABLE accounts (
      seq INTEGER PRIMARY KEY,
      data TEXT NOT NULL CHECK(json_valid(data)),
      id TEXT AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE
        CHECK(json_type(data, '$.id') = 'text' AND length(id) > 0),
      platform TEXT AS (json_extract(data, '$.platform')) STORED NOT NULL
    );
    CREATE INDEX accounts_platform ON accounts(platform, seq);
    CREATE TABLE publications (
      seq INTEGER PRIMARY KEY,
      data TEXT NOT NULL CHECK(json_valid(data)),
      id TEXT AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE,
      work_id TEXT AS (json_extract(data, '$.workId')) STORED NOT NULL,
      account_id TEXT AS (json_extract(data, '$.accountId')) STORED NOT NULL,
      version_n INTEGER AS (json_extract(data, '$.versionN')) STORED NOT NULL,
      status TEXT AS (json_extract(data, '$.status')) STORED NOT NULL
    );
    CREATE INDEX publications_work ON publications(work_id, seq);
    CREATE INDEX publications_dedupe ON publications(work_id, version_n, account_id, status);
  `);
}

function materialGroupCache(db: Database) {
  db.run(`CREATE TABLE material_groups (
    scope TEXT PRIMARY KEY,
    signature TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)),
    updated_at TEXT NOT NULL
  )`);
}

function projectReplyStore(db: Database) {
  db.exec(`
    CREATE TABLE project_replies (
      seq INTEGER PRIMARY KEY,
      project_id TEXT NOT NULL,
      data TEXT NOT NULL CHECK(json_valid(data))
    );
    CREATE INDEX project_replies_project ON project_replies(project_id, seq);
  `);
}

function chatReceipts(db: Database) {
  db.exec(`CREATE TABLE chat_receipts (
    project_id TEXT NOT NULL, batch_id TEXT NOT NULL, reply_id TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(project_id, batch_id)
  );
  INSERT OR IGNORE INTO chat_receipts
    SELECT project_id, json_extract(data,'$.batchId'), json_extract(data,'$.id'), json_extract(data,'$.createdAt')
    FROM project_replies WHERE json_type(data,'$.batchId')='text';`);
}

// Legacy JSON stays byte-for-byte intact, including proposal and batch IDs.
// Work conversations already have a unique owner in conversation_turns.
function multipleConversations(db: Database) {
  db.exec(`
    CREATE TABLE idea_conversations (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX ideas_project ON idea_conversations(project_id);
    ALTER TABLE project_replies ADD COLUMN conversation_id TEXT AS
      (coalesce(json_extract(data, '$.conversationId'), project_id));
    CREATE INDEX replies_conversation ON project_replies(conversation_id, seq);
  `);
}

// A work started from a proposal belongs to that conversation. Older works can
// recover the source from the reply that opened them; the rest stay on their own.
function workConversation(db: Database) {
  db.exec(`
    UPDATE works SET data = json_set(data, '$.conversationId', (
      SELECT r.conversation_id FROM project_replies r
      WHERE json_extract(r.data, '$.workId') = json_extract(works.data, '$.id')
      ORDER BY r.seq LIMIT 1
    ))
    WHERE json_type(works.data, '$.conversationId') IS NULL
      AND EXISTS (
        SELECT 1 FROM project_replies r
        WHERE json_extract(r.data, '$.workId') = json_extract(works.data, '$.id')
      );
  `);
}

const migrations = [initialSchema, workHistory, materialIndex, conversationStore, accountsAndPublications, materialGroupCache, projectReplyStore, chatReceipts, multipleConversations, workConversation];
let connection: Database | undefined;

export function database(): Database {
  if (connection) return connection;
  const path = dataFile('shizhen.sqlite');
  const fresh = !existsSync(path);
  const db = new Database(path, { create: true, strict: true });
  try {
    if (fresh) chmodSync(path, 0o600);
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.transaction(() => {
      db.run('CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
      const { version } = db.query<{ version: number }, []>('SELECT coalesce(max(version), 0) AS version FROM migrations').get()!;
      if (version > migrations.length) throw new Error('数据库版本较新，请升级拾帧客户端');
      for (let i = version; i < migrations.length; i++) {
        migrations[i](db);
        db.run('INSERT INTO migrations VALUES (?, ?)', [i + 1, new Date().toISOString()]);
      }
    }).immediate();
    connection = db;
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

export function closeDatabase() {
  connection?.close();
  connection = undefined;
}
