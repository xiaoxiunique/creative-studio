import { EventEmitter } from "node:events";
import { consecutiveErrors, dayString, deriveHealth, needsAttention } from "@shared/health";
import {
  platformInfo, type Account, type AccountSummary, type CheckResult, type CheckTrigger, type MetricRow,
  type PlatformId, type SessionCheck, type Settings,
} from "@shared/types";
import { database, kvDelete, kvGet, kvSet } from "../db";
import { log } from "../log";
import { loadSettings, saveSettings } from "../settings";
import { clearPartition } from "../browser/partition";
import { ports } from "../../ports";
import { ADAPTERS } from "../platforms";
import { errorMessage, isPlatformError, loggedInAsOther, OtherWechatAccount, PlatformError, type PlatformProfile } from "../platforms/common";
import * as channels from "../platforms/channels/adapter";
import { renew as renewChannels } from "../platforms/channels/renew";
import { renew as renewKuaishou } from "../platforms/kuaishou/renew";
import { renew as renewWeibo } from "../platforms/weibo/renew";
import { renew as renewToutiao } from "../platforms/toutiao/renew";
import { renew as renewWechatMp } from "../platforms/wechat_mp/renew";
import { normalizePhone, renew as renewDouyin } from "../platforms/douyin/renew";
import { MAX_FAILURES, canRenew, needsScreen, renewDue, renewOnExpiredCheck, renewsAhead } from "../platforms/channels/renewPolicy";
import { withUnlockedScreen } from "../screenUnlock";
import { removeCredential } from "../platforms/credentials";
import { routeQuickLogin } from "../wechatPorts";

/// 账号状态的唯一来源：界面、菜单栏、MCP 都读它；检测、登录、删除都走它，改完发 changed。

const LAST_AUTO_CHECK_KEY = "last_auto_check";
const ERROR_RETRY_MS = 10 * 60 * 1000;
/** 关掉了自动续登录的账号（默认开着）。用电脑上的微信续时授权进来的是别的号，也会自动关掉：每续一次都会挤掉电脑微信那个号的登录 */
const renewOffKey = (id: string) => `auto_renew_off:${id}`;

interface AccountRow {
  id: string; platform: PlatformId; uid: string; nickname: string; handle: string | null; avatarUrl: string | null;
  partition: string; extra: string; createdAt: number; updatedAt: number;
}

const toAccount = (row: AccountRow): Account => ({ ...row, extra: JSON.parse(row.extra || "{}") });

class AccountStore extends EventEmitter {
  private checking = new Set<string>();
  private scheduler: NodeJS.Timeout | null = null;
  /** 能用微信续登录的账号（见 renewPolicy.canRenew）自动续登录连着没成的次数和最近一次的时间；登录成功清掉 */
  private renewFailures = new Map<string, { count: number; at: number }>();
  /** 正在为续登录自动解锁 / 续 / 锁回去 */
  private autoUnlocking = false;
  settings: Settings = loadSettings();
  lastAutoCheckAt: number | null = kvGet<number>(LAST_AUTO_CHECK_KEY);

  // MARK: 读取

  accounts(): Account[] {
    const rows = database().prepare("SELECT * FROM account ORDER BY platform, createdAt").all() as unknown as AccountRow[];
    return rows.map(toAccount);
  }

  account(id: string): Account | null {
    const row = database().prepare("SELECT * FROM account WHERE id = ?").get(id) as unknown as AccountRow | undefined;
    return row ? toAccount(row) : null;
  }

  summaries(): AccountSummary[] {
    return this.accounts().map((account) => this.summarize(account));
  }

  summary(id: string): AccountSummary | null {
    const account = this.account(id);
    return account ? this.summarize(account) : null;
  }

  private summarize(account: Account): AccountSummary {
    const checks = database().prepare(
      "SELECT * FROM session_check WHERE accountId = ? ORDER BY checkedAt DESC, id DESC LIMIT 10",
    ).all(account.id) as unknown as SessionCheck[];
    const health = deriveHealth(checks);
    const errors = consecutiveErrors(checks);
    return {
      account, health, consecutiveErrors: errors, needsAttention: needsAttention(health, errors),
      checking: this.checking.has(account.id), checks, metrics: this.latestMetrics(account.id),
      autoRenew: canRenew(account.platform) ? !kvGet<boolean>(renewOffKey(account.id)) : null,
    };
  }

  private latestMetrics(accountId: string): Record<string, number> {
    const rows = database().prepare(`
      SELECT metric, value FROM account_metric AS m
      WHERE m.accountId = ? AND m.day = (SELECT MAX(day) FROM account_metric WHERE accountId = m.accountId AND metric = m.metric)
    `).all(accountId) as Array<{ metric: string; value: number }>;
    return Object.fromEntries(rows.map((row) => [row.metric, row.value]));
  }

  /** 账号逐日指标（近 days 天，含今天） */
  metricHistory(accountId: string, days = 30): MetricRow[] {
    const start = dayString(new Date(Date.now() - (days - 1) * 86400_000));
    return database().prepare(
      "SELECT day, metric, value FROM account_metric WHERE accountId = ? AND day >= ? ORDER BY day",
    ).all(accountId, start) as unknown as MetricRow[];
  }

  get nextAutoCheckAt(): number | null {
    return this.lastAutoCheckAt ? this.lastAutoCheckAt + this.settings.checkIntervalHours * 3600_000 : null;
  }

  updateSettings(settings: Settings) {
    this.settings = settings;
    saveSettings(settings);
    this.changed();
  }

  changed() {
    this.emit("changed");
  }

  // MARK: 写入

  /** 登录 / 导入得到账号：同平台同 uid 覆盖（换到新分区时清掉旧分区），否则新建。
   *  视频号按名字认，换个微信扫码登录同一个视频号也覆盖原账号 */
  async saveLogin(platform: PlatformId, profile: PlatformProfile, partition: string, options: { fromLink?: boolean } = {}): Promise<Account> {
    const sameChannels = platform === "channels"
      ? this.accounts().find((a) => a.platform === "channels" && a.nickname === profile.nickname) ?? null
      : null;
    const id = sameChannels?.id ?? `${platform}:${profile.uid}`;
    const now = Date.now();
    const existing = this.account(id);
    if (existing) {
      database().prepare(`UPDATE account SET nickname = ?, handle = ?, avatarUrl = ?, partition = ?, extra = ?, updatedAt = ? WHERE id = ?`)
        .run(profile.nickname, profile.handle ?? existing.handle, profile.avatarUrl ?? existing.avatarUrl, partition,
          JSON.stringify({ ...existing.extra, ...profile.extra }), now, id);
      if (existing.partition !== partition) {
        ports().page.closeWorker(id);
        ports().page.releaseLeasesOf(id);
        await clearPartition(existing.partition).catch(() => {});
      }
    } else {
      database().prepare(`INSERT INTO account (id, platform, uid, nickname, handle, avatarUrl, partition, extra, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, platform, profile.uid, profile.nickname, profile.handle, profile.avatarUrl, partition,
          JSON.stringify(profile.extra), now, now);
    }
    this.saveMetrics(id, profile.metrics);
    log.info("Store", `${id} 登录保存（${profile.nickname}）`);
    this.changed();
    const account = this.account(id)!;
    this.renewFailures.delete(id);
    const record = await this.check(account, "login");
    // 另一台电脑同步来的不再往外推，免得两台来回推
    if (record.result === "ok" && !options.fromLink) this.emit("login", this.account(id)!);
    return this.account(id)!;
  }

  /** 从薯薯导入：分区已经复制好，先把账号信息落库，重新检测由调用方做 */
  importAccount(input: {
    id: string; platform: PlatformId; uid: string; nickname: string; handle: string | null; avatarUrl: string | null;
    partition: string; extra?: Record<string, string>;
  }): Account {
    const now = Date.now();
    database().prepare(`INSERT INTO account (id, platform, uid, nickname, handle, avatarUrl, partition, extra, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.id, input.platform, input.uid, input.nickname, input.handle, input.avatarUrl, input.partition,
        JSON.stringify(input.extra ?? {}), now, now);
    log.info("Store", `${input.id} 从薯薯导入`);
    this.changed();
    return this.account(input.id)!;
  }

  /** 记一笔登录成功（登录不是在本机完成的，比如另一台电脑同步来的） */
  recordLogin(account: Account, detail: string): void {
    this.saveCheck(account, "ok", detail, "page", Date.now(), "login");
    this.changed();
  }

  /** 这个账号退出登录或快到期时要不要自动续登录 */
  setAutoRenew(id: string, on: boolean): void {
    if (on) kvDelete(renewOffKey(id));
    else kvSet(renewOffKey(id), true);
    this.renewFailures.delete(id);
    log.info("Renew", `${id} 自动续登录${on ? "打开" : "关掉"}`);
    this.changed();
  }

  async remove(id: string): Promise<void> {
    const account = this.account(id);
    if (!account) return;
    ports().page.closeWorker(id);
    ports().page.releaseLeasesOf(id);
    database().prepare("DELETE FROM account WHERE id = ?").run(id);
    removeCredential(id);
    kvDelete(renewOffKey(id));
    await clearPartition(account.partition).catch(() => {});
    log.info("Store", `删除账号 ${id}`);
    this.changed();
  }

  private saveMetrics(accountId: string, values: Record<string, number>, day = dayString(new Date())) {
    const statement = database().prepare(`INSERT INTO account_metric (accountId, day, metric, value) VALUES (?, ?, ?, ?)
      ON CONFLICT(accountId, day, metric) DO UPDATE SET value = excluded.value`);
    for (const [metric, value] of Object.entries(values)) {
      if (Number.isFinite(value)) statement.run(accountId, day, metric, value);
    }
  }

  /** 存账号的登录手机号（抖音用短信自动续登录时用），只存在本机数据库里 */
  setLoginPhone(id: string, phone: string): Account {
    const account = this.account(id);
    if (!account) throw new Error(`没有这个账号：${id}`);
    const extra = { ...account.extra, loginPhone: normalizePhone(phone) };
    database().prepare("UPDATE account SET extra = ?, updatedAt = ? WHERE id = ?").run(JSON.stringify(extra), Date.now(), id);
    this.changed();
    return { ...account, extra };
  }

  /** 存账号续登录用哪个微信授权（微信昵称）：电脑上开着几个微信时只让它的页面连这个；传空清掉 */
  setLoginWechat(id: string, nickname: string): Account {
    const account = this.account(id);
    if (!account) throw new Error(`没有这个账号：${id}`);
    const { loginWechat: _, ...rest } = account.extra;
    const extra = nickname.trim() ? { ...rest, loginWechat: nickname.trim() } : rest;
    database().prepare("UPDATE account SET extra = ?, updatedAt = ? WHERE id = ?").run(JSON.stringify(extra), Date.now(), id);
    this.changed();
    return { ...account, extra };
  }

  private updateProfile(account: Account, profile: PlatformProfile) {
    if (profile.uid !== account.uid) return;
    database().prepare("UPDATE account SET nickname = ?, handle = ?, avatarUrl = ?, extra = ?, updatedAt = ? WHERE id = ?")
      .run(profile.nickname, profile.handle ?? account.handle, profile.avatarUrl ?? account.avatarUrl,
        JSON.stringify({ ...account.extra, ...profile.extra }), Date.now(), account.id);
  }

  private saveCheck(account: Account, result: CheckResult, detail: string, method: string, started: number, trigger: CheckTrigger): SessionCheck {
    const checkedAt = Date.now();
    const info = database().prepare(`INSERT INTO session_check (accountId, checkedAt, result, method, detail, durationMs, trigger)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account.id, checkedAt, result, method, detail, checkedAt - started, trigger);
    log.info("Check", `${account.id} ${result}：${detail}`);
    return { id: Number(info.lastInsertRowid), accountId: account.id, checkedAt, result, method, detail, durationMs: checkedAt - started, trigger };
  }

  // MARK: 检测

  /** 有账号在检测或续登录 */
  busy(): boolean {
    return this.checking.size > 0;
  }

  isChecking(id: string) {
    return this.checking.has(id);
  }

  async check(account: Account, trigger: CheckTrigger): Promise<SessionCheck> {
    const before = this.summary(account.id);
    this.checking.add(account.id);
    this.changed();
    let record: SessionCheck;
    try {
      record = await this.perform(account, trigger);
    } finally {
      this.checking.delete(account.id);
    }
    this.changed();
    // 能用微信续登录的账号已经退出登录、屏幕又解锁着：先用电脑上的微信续一次，续成了就不必提醒
    const { system } = ports();
    if (canRenew(account.platform) && renewOnExpiredCheck(record.result, trigger, needsScreen(account.platform) && system.screenLocked(), system.canUnlockScreen())) {
      await this.renew(account);
    }
    this.notifyIfNewProblem(before, this.summary(account.id));
    return record;
  }

  async checkAll(platform: PlatformId | null, trigger: CheckTrigger): Promise<SessionCheck[]> {
    const results: SessionCheck[] = [];
    for (const account of this.accounts().filter((a) => !platform || a.platform === platform)) {
      results.push(await this.check(account, trigger));
    }
    return results;
  }

  /** 平台工具调用失败时，把能说明登录态的错误也记一笔（如写操作遇到身份验证） */
  recordFailure(error: unknown, account: Account, tool: string): boolean {
    if (!isPlatformError(error)) return false;
    const [result, detail] = classify(error);
    if (result === "error") return false;
    this.saveCheck(account, result, `${detail} · MCP ${tool}`, "profile", Date.now(), "mcp");
    this.changed();
    // 发布时才发现能用微信续登录的账号退出了：和检测发现时一样马上续一次，不让调用方等着
    const { system } = ports();
    if (canRenew(account.platform) && !this.checking.has(account.id)
      && renewOnExpiredCheck(result, "mcp", needsScreen(account.platform) && system.screenLocked(), system.canUnlockScreen())) {
      void this.renew(account);
    }
    return true;
  }

  private async perform(account: Account, trigger: CheckTrigger): Promise<SessionCheck> {
    const started = Date.now();
    if (account.platform === "channels") return this.performChannels(account, started, trigger);
    const adapter = ADAPTERS[account.platform];
    try {
      // 笔记 / 作品列表第一页是登录态的权威判定；资料和数据中心顺带读，读不到不影响结论
      await adapter.fetchPosts!(account, null);
      const profile = await optional("资料", () => adapter.fetchProfile(account));
      // 列表按账号 uid 拉，谁登着都拉得到：分区登成别的号时只有资料看得出来
      if (loggedInAsOther(account.platform, account.uid, profile)) {
        return this.saveCheck(account, "expired", `登录的是别的号「${profile!.nickname}」，不是这个号：请重新登录`, "profile", started, trigger);
      }
      const history = adapter.fetchMetricHistory ? await optional("数据中心", () => adapter.fetchMetricHistory!(account)) : null;
      if (profile) {
        this.updateProfile(account, profile);
        this.saveMetrics(account.id, profile.metrics);
      }
      for (const [day, values] of Object.entries(history ?? {})) this.saveMetrics(account.id, values, day);
      const detail = profile ? "拉取资料成功" : `${platformInfo(account.platform).postNoun}列表正常，资料没读到`;
      return this.saveCheck(account, "ok", detail, "profile", started, trigger);
    } catch (error) {
      if (!isPlatformError(error)) log.error("Check", `${account.id} 检测出错：${errorMessage(error)}`);
      const [result, detail] = isPlatformError(error) ? classify(error) : ["error" as const, errorMessage(error)];
      return this.saveCheck(account, result, detail, "profile", started, trigger);
    }
  }

  private async performChannels(account: Account, started: number, trigger: CheckTrigger): Promise<SessionCheck> {
    try {
      const state = await channels.check(account);
      if (state.kind === "signedOut") return this.saveCheck(account, "expired", "视频号后台要求重新登录", "page", started, trigger);
      if (state.kind === "unknown") return this.saveCheck(account, "error", "视频号页面未显示可识别的登录状态", "page", started, trigger);
      if (!channels.isSameAccount(account, state.profile)) return this.saveCheck(account, "error", "会话对应的视频号发生变化", "page", started, trigger);
      this.updateProfile(account, { ...state.profile, uid: account.uid, nickname: channels.nameOf(account, state.profile) });
      this.saveMetrics(account.id, state.profile.metrics);
      return this.saveCheck(account, "ok", "视频号后台可访问", "page", started, trigger);
    } catch (error) {
      return this.saveCheck(account, "error", errorMessage(error), "page", started, trigger);
    }
  }

  // MARK: 定时检测

  startScheduler() {
    if (this.scheduler) return;
    const tick = () => void this.tick().catch((error) => log.error("Scheduler", errorMessage(error)));
    this.scheduler = setInterval(tick, 60_000);
    setTimeout(tick, 5_000);
    // 锁屏时续登录点不动、也不该算失败：一解锁就清掉失败次数，到期的马上续
    ports().system.onUnlock(() => {
      // 自己为续登录解开的不算人回来了：不然失败次数每次都被清零，永远到不了上限
      if (this.autoUnlocking) return;
      this.renewFailures.clear();
      tick();
    });
  }

  private running = false;

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.renewDueAccounts();
      const now = Date.now();
      const interval = this.settings.checkIntervalHours * 3600_000;
      if (!this.lastAutoCheckAt || now - this.lastAutoCheckAt >= interval) {
        this.lastAutoCheckAt = now;
        kvSet(LAST_AUTO_CHECK_KEY, now);
        await this.checkAll(null, "auto");
        return;
      }
      for (const summary of this.summaries()) {
        if (this.checking.has(summary.account.id)) continue;
        // 新加进来还没检测过的不等下一轮；检测出错的 10 分钟后重试，连续出错到阈值后等下一轮
        const retryError = summary.health === "error" && summary.consecutiveErrors < 3
          && summary.checks[0] && now - summary.checks[0].checkedAt >= ERROR_RETRY_MS;
        if (summary.health === "unchecked" || retryError) await this.check(summary.account, "auto");
      }
    } finally {
      this.running = false;
    }
  }

  /** 最近一次登录成功（登录窗口或自动续登录）的时间 */
  private loginAt(id: string): number | null {
    const row = database().prepare(
      "SELECT checkedAt FROM session_check WHERE accountId = ? AND trigger = 'login' AND result = 'ok' ORDER BY checkedAt DESC LIMIT 1",
    ).get(id) as { checkedAt: number } | undefined;
    return row?.checkedAt ?? null;
  }

  private async renewDueAccounts() {
    const now = Date.now();
    for (const summary of this.summaries()) {
      const { account } = summary;
      if (!canRenew(account.platform) || this.checking.has(account.id)) continue;
      const failure = this.renewFailures.get(account.id);
      const due = renewDue({
        // 不提前续的平台不看登录了多久，只看是不是已经退出
        loginAt: renewsAhead(account.platform) ? this.loginAt(account.id) : null, expired: summary.health === "expired",
        failures: failure?.count ?? 0, lastFailureAt: failure?.at ?? null,
        locked: needsScreen(account.platform) && ports().system.screenLocked(), canUnlock: ports().system.canUnlockScreen(),
      }, now);
      if (due) await this.renew(account);
    }
  }

  /** 视频号趁会话快到期（或已失效）、其它能续的平台已失效时重新登录一次（抖音用短信验证码，其它用电脑上的微信授权）；成功记一笔登录，没成功旧会话不动 */
  private async renew(account: Account) {
    if (kvGet<boolean>(renewOffKey(account.id))) return;
    const started = Date.now();
    this.checking.add(account.id);
    this.changed();
    try {
      // 锁着屏就先用存的 Mac 登录密码解开，续完锁回去
      this.autoUnlocking = needsScreen(account.platform) && ports().system.screenLocked();
      // 电脑上开着几个微信时，只让这个账号的页面连它对应的那个
      if (account.platform !== "douyin") await routeQuickLogin(account);
      const run = { kuaishou: renewKuaishou, weibo: renewWeibo, toutiao: renewToutiao, wechat_mp: renewWechatMp, douyin: renewDouyin }[account.platform as string] ?? renewChannels;
      const profile = needsScreen(account.platform) ? await withUnlockedScreen(ports().system, () => run(account)) : await run(account);
      const nickname = account.platform === "channels" ? channels.nameOf(account, profile) : account.nickname;
      this.updateProfile(account, { ...profile, uid: account.uid, nickname });
      this.saveMetrics(account.id, profile.metrics);
      this.renewFailures.delete(account.id);
      this.saveCheck(account, "ok", account.platform === "douyin" ? "用短信验证码自动续登录成功" : "用电脑上的微信自动续登录成功", "page", started, "login");
      this.emit("login", this.account(account.id) ?? account);
    } catch (error) {
      const count = (this.renewFailures.get(account.id)?.count ?? 0) + 1;
      this.renewFailures.set(account.id, { count, at: Date.now() });
      log.error("Renew", `${account.id} 自动续登录没成（第 ${count} 次）：${errorMessage(error)}`);
      if (error instanceof OtherWechatAccount) {
        this.setAutoRenew(account.id, false);
        if (this.settings.notifyOnProblem) {
          ports().system.notify(
            `${platformInfo(account.platform).label} · ${account.nickname}`,
            `电脑上的微信不是这个号（${errorMessage(error)}），自动续登录已关掉。快到期时请扫码重新登录`,
          );
        }
        return;
      }
      if (count >= MAX_FAILURES && this.settings.notifyOnProblem) {
        ports().system.notify(
          `${platformInfo(account.platform).label} · ${account.nickname}`,
          `自动续登录连着 ${count} 次没成：${errorMessage(error)}。请手动重新登录`,
        );
      }
    } finally {
      this.autoUnlocking = false;
      this.checking.delete(account.id);
      this.changed();
    }
  }

  private notifyIfNewProblem(before: AccountSummary | null, after: AccountSummary | null) {
    if (!this.settings.notifyOnProblem || !after?.needsAttention) return;
    if (before?.needsAttention && before.health === after.health) return;
    const reason = after.health === "expired" ? "登录已失效，需要重新登录"
      : after.health === "verify" ? "平台要求身份验证，写操作会失败"
      : after.health === "banned" ? "平台返回账号受限"
      : `连续 ${after.consecutiveErrors} 次检测没有完成：${after.checks[0]?.detail ?? ""}`;
    ports().system.notify(`${platformInfo(after.account.platform).label} · ${after.account.nickname}`, reason);
  }
}

export function classify(error: PlatformError): [CheckResult, string] {
  switch (error.kind) {
    case "loginRequired": return ["expired", "平台返回登录已失效"];
    case "riskVerification": return ["verify", "平台要求身份验证"];
    case "accountBanned": return ["banned", "平台返回账号受限"];
    case "rateLimited": return ["error", "平台提示操作太频繁"];
    case "unsupported": return ["error", "该平台暂不支持检测"];
    default: return ["error", error.message];
  }
}

/** 读附带数据：登录失效照常上抛，其它错误只记日志、返回 null */
async function optional<T>(what: string, body: () => Promise<T>): Promise<T | null> {
  try {
    return await body();
  } catch (error) {
    if (isPlatformError(error, "loginRequired")) throw error;
    log.error("Check", `读取${what}失败：${errorMessage(error)}`);
    return null;
  }
}

export const store = new AccountStore();
