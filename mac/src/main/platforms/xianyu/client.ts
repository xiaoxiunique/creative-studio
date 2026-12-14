import { createHash } from "node:crypto";
import type { Account } from "@shared/types";
import { applySetCookies, cookieValue, platformCookieHeader } from "../../browser/partition";
import { PlatformError, asArray, asRecord, https, metrics, request, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";
import { log } from "../../log";

/// 闲鱼 mtop（对照 Swift XianyuClient，协议对齐 forkbot）：
/// POST h5api.m.goofish.com/h5/<api>/<version>/，form body 只有 data；签名 md5(token&t&34839810&data)，token 取 _m_h5_tk 下划线前半段；
/// 服务端在 Set-Cookie 里换发 _m_h5_tk，令牌过期重签一次（换发的 Cookie 写回账号分区）；风控不重试。

const APP_KEY = "34839810";
const HOST = "https://h5api.m.goofish.com/h5";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

export function sign(t: string, token: string, data: string): string {
  return createHash("md5").update(`${token}&${t}&${APP_KEY}&${data}`).digest("hex");
}

/** 键排序的 JSON（与 Swift .sortedKeys 一致） */
export function jsonString(object: Record<string, unknown>): string {
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value as object).sort().map((k) => [k, sort((value as any)[k])]));
    }
    return value;
  };
  return JSON.stringify(sort(object));
}

export const isTokenExpired = (ret: string) => ["TOKEN_EXPIRED", "TOKEN_EXOIRED", "FAIL_SYS_TOKEN_EMPTY"].some((k) => ret.includes(k));
export const isLoginExpired = (ret: string) => ["FAIL_SYS_SESSION_EXPIRED", "FAIL_SYS_LOGIN", "Session过期", "请登录"].some((k) => ret.includes(k));
export const isRisk = (ret: string) => ["FAIL_SYS_USER_VALIDATE", "RGV587_ERROR", "哎哟喂", "punish?x5secdata", "captcha"].some((k) => ret.includes(k));

/** 接口换发的 Cookie 里只认签名用的 token；登录 Cookie（cookie2、unb、sgcookie…）、风控标记（x5sec）都不写回 */
const TOKEN_COOKIES = new Set(["_m_h5_tk", "_m_h5_tk_enc"]);
const cookieName = (line: string) => line.split("=")[0].trim();

/**
 * 写回分区的 Set-Cookie 只留签名 token。分区和客服页（闲鱼网页版）共用：以前全写回，还把 .taobao.com 的改成
 * .goofish.com，风控或换发时下来的登录 Cookie（删除 / 改写）会把网页的登录态弄坏，客服页变成「登录」。
 */
export function tokenSetCookies(setCookies: string[]): string[] {
  return setCookies.filter((line) => TOKEN_COOKIES.has(cookieName(line)));
}

/** 用 cookie 串调一个 mtop 接口；partition 不为空时把换发的签名 token 写回分区（别的 Cookie 不动） */
export async function call(
  partition: string | null, cookieHeader: string, api: string, data: Record<string, unknown> = {},
  version = "1.0", spmCnt = "a21ybx.home.0.0",
): Promise<Record<string, any>> {
  const dataString = jsonString(data);
  let cookie = cookieHeader;
  let lastRet: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = String(Date.now());
    const token = (cookieValue(cookie, "_m_h5_tk") ?? "").split("_")[0];
    const params = new URLSearchParams({
      jsv: "2.7.2", appKey: APP_KEY, t, sign: sign(t, token, dataString), v: version, type: "originaljson",
      accountSite: "xianyu", dataType: "json", timeout: "20000", api, sessionOption: "AutoLoginOnly", spm_cnt: spmCnt,
    });
    const url = `${HOST}/${api}/${version}/?${params}`;
    const response = await request(url, {
      method: "POST",
      body: "data=" + encodeURIComponent(dataString),
      headers: {
        "User-Agent": UA, Accept: "application/json", "Accept-Language": "en,zh-CN;q=0.9,zh;q=0.8",
        Origin: "https://www.goofish.com", Referer: "https://www.goofish.com/",
        "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie,
      },
    });
    if (response.status === 401 || response.status === 403) throw PlatformError.risk();
    const all = response.headers.getSetCookie();
    const setCookies = tokenSetCookies(all);
    const skipped = all.filter((line) => !setCookies.includes(line)).map(cookieName);
    if (skipped.length > 0) log.info("Xianyu", `${api} 换发的 Cookie 没写回分区：${skipped.join(", ")}`);
    if (setCookies.length > 0) {
      cookie = mergeSetCookies(cookie, setCookies);
      if (partition) await applySetCookies(partition, "https://www.goofish.com/", setCookies.map(withGoofishDomain));
    }
    let payload: Record<string, any>;
    try {
      payload = parseMtopJson(await response.text());
    } catch {
      throw PlatformError.failed(`闲鱼接口返回异常（HTTP ${response.status}）`);
    }
    const ret = asArray(payload.ret).map(String);
    if (ret.some((r) => r.includes("SUCCESS"))) return payload;
    lastRet = ret;
    const joined = ret.join("; ");
    if (isRisk(joined)) throw PlatformError.risk();
    if (isLoginExpired(joined)) throw PlatformError.loginRequired();
    if (attempt === 0 && isTokenExpired(joined)) continue;
    break;
  }
  throw PlatformError.failed(lastRet.length ? `闲鱼接口失败：${lastRet.join("; ")}` : "闲鱼接口返回异常");
}

/** 解析 mtop 响应：16 位以上的整数（订单号是 19 位）先加引号，按字符串读，免得 JSON.parse 丢精度 */
export function parseMtopJson(text: string): Record<string, any> {
  // 逐字符走：只改字符串外面的数字（字符串里嵌着的 JSON 不动）
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "-" || (c >= "0" && c <= "9")) {
      let j = i + 1;
      while (j < text.length && /[0-9.eE+-]/.test(text[j])) j++;
      const number = text.slice(i, j);
      out += /^-?\d{16,}$/.test(number) ? `"${number}"` : number;
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out);
}

/** mtop 下发的 Cookie 域名是 .goofish.com / .taobao.com 等；只把 goofish 的写回分区 */
function withGoofishDomain(line: string): string {
  return /domain=\.?goofish\.com/i.test(line) ? line : line.replace(/;\s*domain=[^;]*/i, "") + "; Domain=.goofish.com";
}

export function mergeSetCookies(cookie: string, setCookies: string[]): string {
  const pairs = cookie.split(";").map((p) => p.trim()).filter(Boolean);
  for (const line of setCookies) {
    const pair = line.split(";")[0].trim();
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const name = pair.slice(0, index);
    const existing = pairs.findIndex((p) => p.startsWith(name + "="));
    if (existing >= 0) pairs[existing] = pair;
    else pairs.push(pair);
  }
  return pairs.join("; ");
}

// MARK: - 适配器

export const cookieOf = (account: Account) => platformCookieHeader(account.partition, "xianyu");
export const callAs = async (account: Account, api: string, data: Record<string, unknown> = {}, version = "1.0", spm = "a21ybx.home.0.0") =>
  call(account.partition, await cookieOf(account), api, data, version, spm);

/** nav 的 data.module.base → 资料 */
export function profileFromNav(json: Record<string, any>, uid: string): PlatformProfile | null {
  const base = asRecord(asRecord(asRecord(json.data).module).base);
  const name = str(base.displayName ?? base.displayNick);
  if (!name) return null;
  const sold = base.soldCount;
  const extra: Record<string, string> = {};
  for (const key of ["soldCount", "collectionCount", "purchaseCount"]) {
    const value = str(base[key]);
    if (value) extra[key] = value;
  }
  return {
    uid, nickname: name, avatarUrl: https(str(base.avatar)), handle: str(base.displayNick) ?? uid,
    metrics: metrics([["followers", base.followers], ["following", base.following], ["items_sold", sold]]),
    extra,
  };
}

export async function profileWithCookie(partition: string | null, cookie: string, uid: string): Promise<PlatformProfile | null> {
  return profileFromNav(await call(partition, cookie, "mtop.idle.web.user.page.nav"), uid);
}

/** 资料走个人页 nav；在售 / 已售数量补自商品列表第一页的分组计数 */
export async function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  const profile = profileFromNav(await callAs(account, "mtop.idle.web.user.page.nav"), account.uid);
  if (!profile) return null;
  try {
    const page = await callAs(account, "mtop.idle.web.xyh.item.list",
      { needGroupInfo: true, pageNumber: 1, pageSize: 20, userId: account.uid }, "1.0", "a21ybx.personal.0.0");
    for (const group of asArray(asRecord(page.data).itemGroupList)) {
      const name = str(group.groupName);
      const value = Number(group.itemNumber);
      if (!Number.isFinite(value)) continue;
      if (name === "在售") profile.metrics.items_on_sale = value;
      if (name === "已售出") profile.metrics.items_sold = value;
    }
  } catch {
    // 分组计数读不到不影响资料
  }
  return profile;
}

const visibility = (status: number): PlatformPost["visibility"] => (status === 0 ? "public" : status === 1 ? "sold" : "offShelf");

/** xyh.item.list 的一条卡片 → 统一结构 */
export function postFromCard(card: Record<string, any>): PlatformPost | null {
  const data = asRecord(card.cardData);
  const detail = asRecord(data.detailParams);
  const id = str(data.id ?? detail.itemId);
  if (!id) return null;
  const status = Number(data.itemStatus ?? 0) || 0;
  const extra: Record<string, string> = {};
  const price = str(asRecord(data.priceInfo).price ?? detail.soldPrice);
  if (price) extra.price = price;
  extra.itemStatus = String(status);
  const postInfo = str(detail.postInfo);
  if (postInfo) extra.postInfo = postInfo;
  return {
    id, type: "item", title: str(data.title ?? detail.title), text: null,
    coverUrl: https(str(asRecord(data.picInfo).picUrl ?? detail.picUrl)),
    url: `https://www.goofish.com/item?id=${id}`, visibility: visibility(status), publishedAt: null, metrics: {}, extra,
  };
}

/** 商品列表；cursor 是页码（从 0 起），接口 pageNumber 从 1 起 */
export async function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  const page = Number(cursor ?? "0") || 0;
  const json = await callAs(account, "mtop.idle.web.xyh.item.list",
    { needGroupInfo: true, pageNumber: page + 1, pageSize: 20, userId: account.uid }, "1.0", "a21ybx.personal.0.0");
  const data = asRecord(json.data);
  const cards = asArray(data.cardList);
  const hasMore = data.nextPage === true;
  return {
    posts: cards.map(postFromCard).filter((p): p is PlatformPost => p !== null),
    nextCursor: hasMore && cards.length > 0 ? String(page + 1) : null,
  };
}

/** 下架（可逆，但没有重新上架接口） */
export async function delist(account: Account, itemId: string): Promise<void> {
  await callAs(account, "mtop.taobao.idle.item.downshelf", { itemId }, "2.0", "a21ybx.item.0.0");
}

export interface Order {
  orderId: string;
  itemId: string;
  itemTitle: string;
  status: string;
  buyerId: string;
  buyerNick: string;
  buyNum: number;
  amount: string;
  inRefund: boolean;
  needsShipping: boolean;
}

const PENDING_SHIP = ["待发货", "已付款", "等待你发货", "buyer_paid"];

export function orderFrom(item: Record<string, any>): Order | null {
  const common = asRecord(item.commonData);
  const orderId = str(common.orderId);
  if (!orderId) return null;
  const inRefund = common.inRefund === true;
  const status = str(common.orderStatus) ?? "";
  const price = asRecord(item.priceVO);
  return {
    orderId, itemId: str(common.itemId) ?? "", itemTitle: str(asRecord(item.itemVO).title) ?? "未知商品", status,
    buyerId: str(asRecord(item.buyerInfoVO).buyerId) ?? "", buyerNick: str(asRecord(item.buyerInfoVO).userNick) ?? "买家",
    buyNum: Number(price.buyNum ?? 1) || 1, amount: str(price.totalPrice) ?? "", inRefund,
    needsShipping: !inRefund && PENDING_SHIP.some((s) => status.includes(s)),
  };
}

export async function soldOrders(account: Account, page: number): Promise<Order[]> {
  const json = await callAs(account, "mtop.taobao.idle.trade.merchant.sold.get", {
    pageNumber: page, rowsPerPage: 20, orderIds: "", queryCode: "ALL", orderSearchParam: "{}",
  });
  return asArray(asRecord(asRecord(json.data).module).items).map(orderFrom).filter((o): o is Order => o !== null);
}

/** 订单的规格：发货页「规格」那一行（没规格的商品那一行是类目名，调用方自己判断信不信）；读不到是 null */
export async function orderSpec(account: Account, orderId: string): Promise<string | null> {
  const json = await callAs(account, "mtop.taobao.idle.logistics.merchant.consign.page.render", { tradeId: orderId });
  const first = asRecord(asArray(asRecord(json.data).bizOrderInfoList)[0]);
  const line = asArray(asRecord(first.itemVO).itemInfoLines).map(asRecord).find((row) => str(row.key) === "规格");
  return line ? str(line.value) ?? null : null;
}

/** 虚拟发货（不走物流）：订单变成已发货 */
export async function consignDummy(account: Account, orderId: string): Promise<void> {
  await callAs(account, "mtop.taobao.idle.logistic.consign.dummy", { orderId, tradeText: "", picList: [], newUnconsign: true });
}

export interface SearchItem {
  itemId: string;
  title: string;
  price: string;
  sellerNick: string;
  city: string;
  wantCount: string;
  url: string;
}

/** 搜索结果：ID / 价格在 main.clickParam.args，标题在 main.exContent */
export function searchItemFrom(entry: Record<string, any>): SearchItem | null {
  const main = asRecord(asRecord(asRecord(entry.data).item).main);
  const args = asRecord(asRecord(main.clickParam).args);
  const ex = asRecord(main.exContent);
  const detail = asRecord(ex.detailParams);
  const id = str(args.item_id ?? args.id);
  if (!id) return null;
  return {
    itemId: id, title: str(ex.title ?? detail.title) ?? "未命名商品", price: str(args.price ?? detail.soldPrice) ?? "",
    sellerNick: str(ex.userNickName) ?? "", city: str(args.p_city) ?? "", wantCount: str(ex.wantCnt ?? ex.wantNum) ?? "",
    url: `https://www.goofish.com/item?id=${id}`,
  };
}

export async function search(account: Account, keyword: string, page: number) {
  const json = await callAs(account, "mtop.taobao.idlemtopsearch.pc.search", {
    pageNumber: page, keyword, fromFilter: false, rowsPerPage: 30, sortValue: "", sortField: "", customDistance: "",
    gps: "", propValueStr: { searchFilter: "" }, customGps: "", searchReqFromPage: "pcSearch", extraFilterValue: "",
    userPositionJson: "",
  }, "1.0", "a21ybx.search.0.0");
  const data = asRecord(json.data);
  const info = asRecord(data.resultInfo);
  const total = Number(asRecord(info.searchResControlFields).numFound);
  return {
    hasMore: info.hasNextPage === true,
    total: Number.isFinite(total) ? total : null,
    items: asArray(data.resultList).map(searchItemFrom).filter((i): i is SearchItem => i !== null),
  };
}
