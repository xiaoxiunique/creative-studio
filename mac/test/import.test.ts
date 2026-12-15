import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Account, SessionCheck } from "@shared/types";
import { database } from "../src/main/db";
import { store } from "../src/main/accounts/store";
import { importFromShushu, listImportable } from "../src/main/accounts/import";
import { fakeSystemPort } from "./fake-ports";

test("旧库中已移除平台的账号不再加载，原始记录保留", () => {
  const db = database();
  const id = "legacy:9";
  db.prepare(`INSERT INTO account (id, platform, uid, nickname, partition, createdAt, updatedAt)
    VALUES (?, 'legacy', '9', '旧平台号', 'persist:legacy', 1, 2)`).run(id);
  try {
    expect(store.accounts().some((a) => a.id === id)).toBe(false);
    expect(store.account(id)).toBeNull();
    expect(db.prepare("SELECT id FROM account WHERE id = ?").get(id)).toEqual({ id });
  } finally {
    db.prepare("DELETE FROM account WHERE id = ?").run(id);
  }
});

describe("从薯薯导入账号", () => {
  let root: string;
  let previous: string | undefined;
  const originalCheck = store.check;
  const checked: Array<{ id: string; trigger: string }> = [];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "shushu-source-"));
    previous = process.env.SHUSHU_HOME;
    process.env.SHUSHU_HOME = root;
    checked.length = 0;
    // 检测要开后台页等外部能力，这里只验证导入后确实按新分区重新检测
    store.check = async (account: Account, trigger: SessionCheck["trigger"]) => {
      checked.push({ id: account.id, trigger });
      return { id: 1, accountId: account.id, checkedAt: Date.now(), result: "ok", method: "profile", detail: "测试", durationMs: 1, trigger };
    };
  });

  afterEach(async () => {
    store.check = originalCheck;
    if (previous === undefined) delete process.env.SHUSHU_HOME;
    else process.env.SHUSHU_HOME = previous;
    for (const account of store.accounts().filter((a) => a.id === "weibo:42")) await store.remove(account.id);
    rmSync(root, { recursive: true, force: true });
  });

  function seed() {
    const partition = "acct-11111111-2222-3333-4444-555555555555";
    const dir = join(root, "Partitions", partition);
    mkdirSync(join(dir, "Cache"), { recursive: true });
    mkdirSync(join(dir, "Local Storage"), { recursive: true });
    writeFileSync(join(dir, "Cookies"), "original-cookie-db");
    writeFileSync(join(dir, "Cache", "cached"), "skip me");
    writeFileSync(join(dir, "Local Storage", "leveldb"), "local");
    const db = new Database(join(root, "shushu.sqlite"), { create: true });
    db.exec(`
      CREATE TABLE account (id TEXT PRIMARY KEY, platform TEXT, uid TEXT, nickname TEXT, handle TEXT, avatarUrl TEXT,
        partition TEXT, extra TEXT DEFAULT '{}', createdAt INTEGER, updatedAt INTEGER);
      CREATE TABLE session_check (id INTEGER PRIMARY KEY, accountId TEXT, checkedAt INTEGER, result TEXT, method TEXT,
        detail TEXT, durationMs INTEGER, trigger TEXT);
    `);
    const insert = db.query("INSERT INTO account VALUES (?,?,?,?,?,?,?,?,?,?)");
    insert.run("weibo:42", "weibo", "42", "导入测试号", "42", null, `persist:${partition}`, '{"loginWechat":"家人"}', 1, 2);
    insert.run("legacy:9", "legacy", "9", "旧平台号", null, null, "persist:acct-99999999-2222-3333-4444-555555555555", "{}", 1, 2);
    db.query("INSERT INTO session_check(accountId, checkedAt, result, method, detail, durationMs, trigger) VALUES (?,?,?,?,?,?,?)")
      .run("weibo:42", 3, "ok", "profile", "微博接口可访问", 1, "login");
    db.close();
    return partition;
  }

  test("没有薯薯数据时说明原因", () => {
    const empty = mkdtempSync(join(tmpdir(), "shushu-empty-"));
    try {
      process.env.SHUSHU_HOME = empty;
      expect(listImportable()).toMatchObject({ available: false, accounts: [] });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("只列出拍板还支持的平台；导入复制分区、落库并重新检测，不改源数据", async () => {
    const sourcePartition = seed();
    const listed = listImportable();
    expect(listed.available).toBe(true);
    expect(listed.accounts.map((a) => a.id)).toEqual(["weibo:42"]);
    expect(listed.accounts[0]).toMatchObject({ nickname: "导入测试号", sourceStatus: "ok" });

    const result = await importFromShushu(["weibo:42"]);
    expect(result.errors).toEqual([]);
    expect(result.accounts).toHaveLength(1);
    const account = result.accounts[0];
    expect(account).toMatchObject({ id: "weibo:42", platform: "weibo", nickname: "导入测试号", extra: { loginWechat: "家人" } });
    expect(account.partition).toMatch(/^persist:acct-/);
    expect(account.partition).not.toBe(`persist:${sourcePartition}`);

    const copied = join(fakeSystemPort.userDataPath(), "Partitions", account.partition.replace(/^persist:/, ""));
    expect(readFileSync(join(copied, "Cookies"), "utf8")).toBe("original-cookie-db");
    expect(existsSync(join(copied, "Local Storage", "leveldb"))).toBe(true);
    expect(existsSync(join(copied, "Cache"))).toBe(false);
    expect(checked).toEqual([{ id: "weibo:42", trigger: "manual" }]);
    expect(store.account("weibo:42")?.nickname).toBe("导入测试号");
    // 源分区和库原样保留
    expect(readFileSync(join(root, "Partitions", sourcePartition, "Cookies"), "utf8")).toBe("original-cookie-db");
    expect(existsSync(join(root, "Partitions", sourcePartition, "Cache", "cached"))).toBe(true);

    const again = await importFromShushu(["weibo:42"]);
    expect(again.accounts).toEqual([]);
    expect(again.errors[0]?.error).toBe("拍板里已经有这个账号");
  });
});
