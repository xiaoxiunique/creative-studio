// 主进程与界面共用的类型和常量。

export type PlatformId =
  | "xiaohongshu" | "douyin" | "xianyu" | "channels"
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
    id: "xianyu", label: "闲鱼", badge: "鱼", color: "#f5c400", postNoun: "商品", handleLabel: "闲鱼号",
    tiles: [["items_on_sale", "在售商品"], ["items_sold", "已售出"], ["followers", "粉丝"], ["following", "关注"]],
    trends: [{ key: "items_on_sale", title: "在售商品", daily: false }, { key: "followers", title: "粉丝", daily: false }],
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

/** 侧栏里置灰的「暂不支持」平台 */
export const UPCOMING_PLATFORMS = [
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
  /** 另一台电脑的地址（如 http://100.92.130.20:8793）：本机视频号登录 / 续登录成功后推过去，也从它取 App 更新；空就不推 */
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

/** 闲鱼客服 IM：窗口状态 + 收发计数 */
export interface XianyuImStatus {
  accountId: string;
  open: boolean;
  /** 窗口显示着（false 就是在后台跑） */
  visible: boolean;
  url: string;
  injected: boolean;
  lastMessageAt: number | null;
  lastReplyAt: number | null;
  lastError: string | null;
  inbound: number;
  outbound: number;
  /** 窗口里正打开的会话（买家昵称） */
  conversation: string;
  /** 左侧列表里有未读消息的会话数 */
  unread: number;
  /** 按规则 / bp 排着队、还没发出去的回复数 */
  pending: number;
  /** 开了 bp 后有买家在问、但还没写资料的商品 ID */
  missingItems: string[];
  /** 客服页没登录（闲鱼网页登录失效）：收不到消息，自动回复等于停了 */
  loggedOut: boolean;
}

export type XianyuReplyMatchType = "first" | "system" | "fallback";

export interface XianyuReplyRule {
  id: string;
  matchType: XianyuReplyMatchType;
  content: string;
  enabled: boolean;
}

/** 设置页列出的闲鱼商品 */
export interface XianyuItem {
  id: string;
  title: string;
  coverUrl: string | null;
  price: string | null;
  status: "onSale" | "sold" | "offShelf";
}

/** 商品的一个规格（买家拍的时候选的那个），价格和说明按规格分开 */
export interface XianyuItemSpec {
  name: string;
  price: string;
  note: string;
}

export interface XianyuItemProfile {
  title: string;
  /** 这个商品卖什么、价格、设备、常见问题 */
  profile: string;
  specs: XianyuItemSpec[];
}

/** bp（bypass）当回复引擎：每个买家一个 bp 会话，记得聊过什么 */
export interface XianyuBpConfig {
  enabled: boolean;
  /** bp 的 provider/model，如 go3/deepseek-v4.1-flash */
  model: string;
  /** 通用资料：所有商品都一样的（说话风格、发货、售后） */
  common: string;
  /** 商品资料，按闲鱼商品 ID；没写资料的商品不交给 bp */
  items: Record<string, XianyuItemProfile>;
  /** true：先用关键词规则，没命中再问 bp；false：直接交给 bp，跳过关键词 */
  fallback: boolean;
  timeoutMs: number;
}

export interface XianyuReplyConfig {
  enabled: boolean;
  timeStart: string;
  timeEnd: string;
  delaySec: number;
  sameReplyIntervalMs: number;
  rules: XianyuReplyRule[];
  bp: XianyuBpConfig;
}

export interface XianyuImEvent {
  id: string;
  sessionKey: string;
  direction: "in" | "out";
  text: string;
  at: number;
  source: "dom" | "ws";
  system?: boolean;
  /** 对方发的模板卡片，读不出字（文字是「[卡片]」） */
  card?: boolean;
  /** 对方的闲鱼用户 ID（会话里对方主页链接） */
  peerId?: string;
  /** 页面上这个会话里我方还没说过话（买家的第一句） */
  first?: boolean;
  /** 这个会话挂的闲鱼商品 ID */
  itemId?: string;
  /** 页面上这句之前最近 20 条聊天（旧 → 新） */
  context?: { who: "buyer" | "me" | "other"; text: string }[];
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
  xianyuIm: XianyuImStatus[];
  cdpUrl: string;
  dbPath: string;
  /** 接收另一台电脑用的地址（没连 Tailscale 就是 null） */
  linkAddress: string | null;
  update: { version: string; feed: string | null; available: string | null; downloaded: string | null; lastCheck: number | null; error: string | null };
}

export const INTERVAL_CHOICES = [1, 6, 12, 24];

/**
 * 闲鱼回复记录的种类：buyer 买家说的、system 系统消息；rule / bp / stall 自动回复发出的（规则、bp、等卖家时的「稍等」）；
 * ask bp 答不上来交给卖家；manual 卖家亲自回的；silent bp 觉得不用回；failed 没发出去 / bp 出错；dropped 卖家已经亲自回了，自动回复这句不发
 */
export type XianyuLogKind = "buyer" | "system" | "rule" | "bp" | "stall" | "ask" | "manual" | "silent" | "failed" | "dropped"
  | "relay_ask" | "relay_reply" | "relay_forward";

export interface XianyuLogRow {
  id: number;
  at: number;
  accountId: string;
  /** 会话键：买家昵称 + 打码闲鱼号 + #商品 ID */
  session: string;
  buyer: string;
  itemId: string;
  kind: XianyuLogKind;
  text: string;
  note: string | null;
}

/** 某一天的计数（从回复记录算，重启不清零） */
export interface XianyuDayStats {
  received: number;
  replied: number;
  asked: number;
  manual: number;
  failed: number;
}
