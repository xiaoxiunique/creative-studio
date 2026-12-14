// 主进程与界面共用的类型和常量。

export type PlatformId =
  | "xiaohongshu" | "douyin" | "channels"
  | "xiaomifeng" | "zuiyou" | "threads" | "weibo" | "kuaishou" | "bilibili" | "youtube" | "toutiao" | "wechat_mp";

export interface PlatformInfo {
  id: PlatformId;
  label: string;
  badge: string;
  color: string;
  postNoun: string;
  handleLabel: string;
  /** 账号数据卡片的指标格 */
  tiles: Array<[string, string]>;
  /** 趋势图可切换的指标；daily = 平台给的逐日值（合计有意义），否则是每天检测时记下的快照 */
  trends: Array<{ key: string; title: string; daily: boolean }>;
}

export const PLATFORMS: PlatformInfo[] = [
  {
    id: "xiaohongshu", label: "小红书", badge: "红", color: "#ff2442", postNoun: "笔记", handleLabel: "小红书号",
    tiles: [["followers", "粉丝"], ["likes_and_collects", "获赞与收藏"], ["posts", "笔记"], ["following", "关注"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "likes_and_collects", title: "获赞与收藏", daily: false }],
  },
  {
    id: "douyin", label: "抖音", badge: "抖", color: "#121212", postNoun: "作品", handleLabel: "抖音号",
    tiles: [["followers", "粉丝"], ["likes_received", "获赞"], ["posts", "作品"], ["following", "关注"]],
    trends: [
      { key: "daily_views", title: "播放量", daily: true },
      { key: "net_followers", title: "净增粉丝", daily: true },
      { key: "followers", title: "粉丝", daily: false },
    ],
  },
  {
    id: "channels", label: "视频号", badge: "视", color: "#21ab50", postNoun: "视频", handleLabel: "视频号 ID",
    tiles: [["followers", "关注者"], ["posts", "视频"]],
    trends: [{ key: "followers", title: "关注者", daily: false }, { key: "posts", title: "视频", daily: false }],
  },
  {
    id: "xiaomifeng", label: "网易小蜜蜂", badge: "蜜", color: "#f7b500", postNoun: "笔记", handleLabel: "蜜蜂号",
    tiles: [["followers", "粉丝"], ["following", "关注"], ["posts", "笔记"], ["likes_received", "获赞"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "posts", title: "笔记", daily: false }],
  },
  {
    id: "zuiyou", label: "最右", badge: "右", color: "#ff5b3a", postNoun: "动态", handleLabel: "最右号",
    tiles: [["followers", "粉丝"], ["following", "关注"], ["posts", "动态"], ["likes_received", "获赞"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "posts", title: "动态", daily: false }],
  },
  {
    id: "threads", label: "Threads", badge: "T", color: "#000000", postNoun: "帖子", handleLabel: "用户名",
    tiles: [["followers", "粉丝"], ["following", "关注"], ["posts", "帖子"], ["likes_received", "获赞"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "posts", title: "帖子", daily: false }],
  },
  {
    id: "weibo", label: "微博", badge: "微", color: "#e6162d", postNoun: "博文", handleLabel: "微博 ID",
    tiles: [["followers", "粉丝"], ["following", "关注"], ["posts", "微博"], ["likes_received", "获赞"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "posts", title: "微博", daily: false }],
  },
  {
    id: "toutiao", label: "今日头条", badge: "头", color: "#f04142", postNoun: "文章", handleLabel: "头条号",
    tiles: [["followers", "粉丝"], ["views", "总阅读"], ["posts", "文章"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "views", title: "总阅读", daily: false }],
  },
  {
    id: "wechat_mp", label: "微信公众号", badge: "公", color: "#07c160", postNoun: "文章", handleLabel: "原始 ID",
    tiles: [["followers", "关注用户"], ["posts", "已发表"]],
    trends: [{ key: "followers", title: "关注用户", daily: false }, { key: "posts", title: "已发表", daily: false }],
  },
  {
    id: "kuaishou", label: "快手", badge: "快", color: "#ff4906", postNoun: "作品", handleLabel: "快手号",
    tiles: [["followers", "粉丝"], ["following", "关注"], ["posts", "作品"], ["likes_received", "获赞"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "posts", title: "作品", daily: false }],
  },
  {
    id: "bilibili", label: "哔哩哔哩", badge: "B", color: "#00a1d6", postNoun: "稿件", handleLabel: "UID",
    tiles: [["followers", "粉丝"], ["following", "关注"], ["posts", "稿件"]],
    trends: [{ key: "followers", title: "粉丝", daily: false }, { key: "posts", title: "稿件", daily: false }],
  },
  {
    id: "youtube", label: "YouTube", badge: "Y", color: "#ff0033", postNoun: "视频", handleLabel: "@handle",
    tiles: [["followers", "订阅者"], ["posts", "视频"], ["views", "总观看"]],
    trends: [{ key: "followers", title: "订阅者", daily: false }, { key: "views", title: "总观看", daily: false }],
  },
];

export const platformInfo = (id: PlatformId): PlatformInfo => PLATFORMS.find((p) => p.id === id)!;
export const isPlatformId = (value: unknown): value is PlatformId => PLATFORMS.some((p) => p.id === value);

/** 适配器还在、但先不开放的平台：侧栏置灰显示「暂不支持」，登录窗口不列 */
export const PAUSED_PLATFORMS: PlatformId[] = ["xiaomifeng", "zuiyou"];
export const ACTIVE_PLATFORMS = PLATFORMS.filter((p) => !PAUSED_PLATFORMS.includes(p.id));

/** 侧栏里置灰的「暂不支持」平台 */
export const UPCOMING_PLATFORMS = [
  ...PLATFORMS.filter((p) => PAUSED_PLATFORMS.includes(p.id)).map(({ label, badge, color }) => ({ label, badge, color })),
  { label: "X", badge: "X", color: "#000000" },
  { label: "小宇宙", badge: "宇", color: "#7a61ff" },
];

/** 没有网页登录、用协议凭据导入的平台（登录窗口默认「粘贴凭据」） */
export const CREDENTIAL_PLATFORMS: PlatformId[] = ["xiaomifeng", "zuiyou"];

export type CheckResult = "ok" | "expired" | "verify" | "banned" | "error";
export type CheckTrigger = "auto" | "manual" | "mcp" | "login";
export type Health = CheckResult | "unchecked";

export const HEALTH_LABEL: Record<Health, string> = {
  ok: "有效", expired: "已失效", verify: "需验证", banned: "封禁", error: "检测出错", unchecked: "未检测",
};

export const HEALTH_COLOR: Record<Health, string> = {
  ok: "#16a34a", expired: "#dc2626", verify: "#ea580c", banned: "#7c2d12", error: "#a16207", unchecked: "#71717a",
};

/** 连续出错达到这个次数才算「需要处理」并提醒 */
export const ERROR_ALERT_THRESHOLD = 3;

export interface Account {
  id: string;
  platform: PlatformId;
  uid: string;
  nickname: string;
  handle: string | null;
  avatarUrl: string | null;
  /** Electron 会话分区：登录、检测、打开页面、发布都在这里，账号之间互相隔离 */
  partition: string;
  extra: Record<string, string>;
  createdAt: number;
  updatedAt: number;
}

export interface SessionCheck {
  id: number;
  accountId: string;
  checkedAt: number;
  result: CheckResult;
  method: string;
  detail: string;
  durationMs: number;
  trigger: CheckTrigger;
}

export interface ImportableAccount {
  id: string;
  platform: PlatformId;
  uid: string;
  nickname: string;
  handle: string | null;
  avatarUrl: string | null;
  partition: string;
  sourceStatus: Health;
  sourceDetail?: string;
  sourceCheckedAt?: string;
}

export interface ImportableResult {
  available: boolean;
  reason?: string;
  accounts: ImportableAccount[];
}

export interface ImportResult {
  accounts: Account[];
  errors: Array<{ id: string; nickname?: string; error: string }>;
}

export interface AccountSummary {
  account: Account;
  health: Health;
  consecutiveErrors: number;
  needsAttention: boolean;
  checking: boolean;
  /** 最近的检测，新的在前 */
  checks: SessionCheck[];
  metrics: Record<string, number>;
  /** 退出登录或快到期时自动续登录（能续的平台才有，其它 null） */
  autoRenew: boolean | null;
}

export interface MetricRow {
  day: string;
  metric: string;
  value: number;
}

export interface Settings {
  checkIntervalHours: number;
  notifyOnProblem: boolean;
  /** 内嵌浏览器的调试端口（CDP），Playwright / Puppeteer 从这里连 */
  cdpPort: number;
  /** amux serve 的地址，创作、运营模式都连它 */
  amuxUrl: string;
  /** amux serve 的令牌，没开令牌就留空 */
  amuxToken: string;
  /** 接收另一台电脑同步来的登录、给它发 App 更新（只监听 Tailscale 地址） */
  linkListen: boolean;
  /** 接收用的令牌，另一台电脑填它 */
  linkToken: string;
  /** 另一台电脑的地址（如 http://100.92.130.20:8812）：本机视频号登录 / 续登录成功后推过去，也从它取 App 更新；空就不推 */
  linkTarget: string;
  linkTargetToken: string;
  /** 合盖不休眠：插着电时禁止系统休眠（要存了 Mac 登录密码），拔电恢复 */
  lidAwake: boolean;
}

export interface McpConfig {
  isEnabled: boolean;
  port: number;
  requiresToken: boolean;
  token: string;
  disabledTools: string[];
  confirmedTools: string[];
}

export type McpStatus = { state: "stopped" | "starting" | "running" } | { state: "failed"; message: string };

export type ToolKind = "read" | "write" | "secret" | "ui";

export interface ToolInfo {
  name: string;
  description: string;
  kind: ToolKind;
  platform: PlatformId | null;
}

export interface McpCall {
  id: number;
  at: number;
  client: string;
  endpoint: string;
  tool: string;
  accountId: string | null;
  ok: boolean;
  durationMs: number;
  note: string | null;
}

export interface PendingConfirmation {
  id: string;
  client: string;
  tool: string;
  summary: string;
  createdAt: number;
}

/** AI 租用的页面 */
export interface PageLease {
  pageId: string;
  accountId: string;
  owner: string;
  targetId: string;
  url: string;
  acquiredAt: number;
  visible: boolean;
}

/** 账号的后台页（检测、平台工具、发布在这里跑；空闲 10 分钟自动关） */
export interface WorkerInfo {
  accountId: string;
  targetId: string;
  url: string;
  visible: boolean;
  busy: boolean;
  lastUsedAt: number;
}

/** 用户打开的「平台页面」窗口 */
export interface BrowserWindowInfo {
  accountId: string;
  url: string;
}

/** 手机扫码连接（shizhen-server）的状态 */
export interface PhonePairingInfo {
  /** 本机 Tailscale IPv4；没连 Tailscale 时为 null */
  tailscaleIp: string | null;
  /** 本机拾帧服务端口（默认 8821） */
  port: number;
  /** 手机可访问的服务地址（如 http://100.92.130.20:8821）；没连 Tailscale 时为 null */
  serverUrl: string | null;
  /** 扫码配对链接（shizhen://pair?url=...&token=...）；缺地址或令牌时为 null */
  pairUrl: string | null;
  /** 是否已有服务端令牌 */
  hasToken: boolean;
  /** 8821 端口上是否有服务在监听 */
  backendRunning: boolean;
}

export interface RegenerateTokenResult {
  info: PhonePairingInfo;
  /** 本 App 拉起的后端是否已按新令牌重启 */
  restarted: boolean;
  /** 端口上有外部进程在跑，需要用户手动重启该进程才能生效 */
  externalRunning: boolean;
}

/** 推给界面的整体状态 */
export interface AppState {
  summaries: AccountSummary[];
  settings: Settings;
  lastAutoCheckAt: number | null;
  nextAutoCheckAt: number | null;
  mcp: {
    config: McpConfig;
    status: McpStatus;
    baseUrl: string;
    tools: ToolInfo[];
    recentCalls: McpCall[];
    todayCalls: number;
    todayFailures: number;
    pending: PendingConfirmation[];
  };
  pages: PageLease[];
  workers: WorkerInfo[];
  browserWindows: BrowserWindowInfo[];
  cdpUrl: string;
  dbPath: string;
  /** 接收另一台电脑用的地址（没连 Tailscale 就是 null） */
  linkAddress: string | null;
  /** 本机拾帧后端令牌版本：重新生成后递增，让创作模式重连 */
  backendRevision: number;
  update: { version: string; feed: string | null; available: string | null; downloaded: string | null; lastCheck: number | null; error: string | null };
}

export const INTERVAL_CHOICES = [1, 6, 12, 24];
