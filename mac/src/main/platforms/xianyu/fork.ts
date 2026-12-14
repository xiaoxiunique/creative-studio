import type { Account, XianyuItemProfile } from "@shared/types";
import { hasItemProfile } from "@shared/xianyu-reply";
import {
  buildForkPayload, categoryRequest, extractForkSource, forkUniqueCode, itemIdFrom, parseForkCategory, profileFromListing, shortLinkOf,
  type ForkDraft, type ForkImage, type ForkSource,
} from "@shared/xianyu-fork";
import { electron } from "../../shell/electron";
import { log } from "../../log";
import { callAs, cookieOf } from "./client";
import { invalidateXianyuItems } from "./items";
import { listingFromPublish, parseRewrite, rewriteMessage, rewriteSystem } from "@shared/broker";
import { askBpOnce } from "./bp";
import { saveListing } from "./brokerStore";
import { loadXianyuReplyConfig, saveXianyuReplyConfig } from "./replyConfig";

/// 闲鱼 fork：读同款商品的公开详情 → 你改 → 图片传到自己号上 → 推类目 → 发布。拼 body 的纯逻辑在 shared/xianyu-fork.ts。
/// 图片只做两件每次结果都一样的事：去掉元数据（重新编码）、最长边缩到 1600；不做随机裁边 / 缩放这类躲查重的处理。

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";
const UPLOAD_URL = "https://stream-upload.goofish.com/api/upload.api?floderId=0&appkey=xy_chat&_input_charset=utf-8";
const MAX_EDGE = 1600;

/** 链接 / 分享文案 → 商品 ID；m.tb.cn 短链要打开一次，页面里带着 goofish 的商品链接 */
export async function resolveForkItemId(text: string): Promise<string> {
  const direct = itemIdFrom(text);
  if (direct) return direct;
  const short = shortLinkOf(text);
  if (!short) throw new Error("没认出商品：贴闲鱼的分享文案、商品链接或商品 ID");
  const response = await fetch(short, { headers: { "User-Agent": UA }, redirect: "follow", signal: AbortSignal.timeout(15_000) });
  const id = itemIdFrom(response.url) ?? itemIdFrom(await response.text());
  if (!id) throw new Error("短链打开了，但里面没有商品 ID（链接可能过期了）");
  return id;
}

/** 读同款商品的详情（用这个号的登录态；撞风控就照实报，不换匿名会话绕） */
export async function readForkSource(account: Account, text: string): Promise<ForkSource> {
  const itemId = await resolveForkItemId(text);
  const detail = await callAs(account, "mtop.taobao.idle.pc.detail", { itemId }, "1.0", "a21ybx.item.0.0");
  return extractForkSource(detail, itemId);
}

/** 下载一张图，去掉元数据、缩到最长边 1600，传到这个号的闲鱼图床 */
async function uploadImage(account: Account, url: string): Promise<ForkImage> {
  const source = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!source.ok) throw new Error(`图片下载失败（HTTP ${source.status}）：${url}`);
  const raw = Buffer.from(await source.arrayBuffer());
  let image = electron().nativeImage.createFromBuffer(raw);
  if (image.isEmpty()) throw new Error(`图片解不开：${url}`);
  const size = image.getSize();
  const scale = Math.min(1, MAX_EDGE / Math.max(size.width, size.height));
  if (scale < 1) image = image.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale), quality: "best" });
  const png = raw.subarray(0, 4).toString("hex") === "89504e47";
  const data = png ? image.toPNG() : image.toJPEG(92);
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)], { type: png ? "image/png" : "image/jpeg" }), png ? "img.png" : "img.jpg");
  const response = await fetch(UPLOAD_URL, {
    method: "POST", body: form, signal: AbortSignal.timeout(60_000),
    headers: { "User-Agent": UA, Origin: "https://www.goofish.com", Referer: "https://www.goofish.com/", Cookie: await cookieOf(account) },
  });
  const json = await response.json().catch(() => null) as { object?: { url?: string; pix?: string } } | null;
  const uploaded = json?.object?.url;
  if (!response.ok || !uploaded) throw new Error(`图片上传失败（HTTP ${response.status}）${json ? "：" + JSON.stringify(json).slice(0, 200) : ""}`);
  const [width, height] = (json?.object?.pix ?? "").split("x").map(Number);
  return { url: uploaded, width: width || image.getSize().width, height: height || image.getSize().height };
}

/** 发货地址：闲鱼账号的常用地址，没有就发不了 */
async function defaultAddress(account: Account): Promise<Record<string, string>> {
  const res = await callAs(account, "mtop.taobao.idle.local.poi.get", { longitude: 118.78248347393424, latitude: 31.91629189813543 }, "1.0", "a21ybx.publish.0.0");
  const data = (res.data ?? {}) as Record<string, any>;
  const a = data.selectedPoi ?? (Array.isArray(data.commonAddresses) ? data.commonAddresses[0] : null);
  if (!a) throw new Error("取不到发货地址：先在闲鱼 App 或网页上设置发货地址");
  return {
    area: a.area ?? "", city: a.city ?? "", divisionId: a.divisionId ?? "", gps: `${a.longitude ?? ""},${a.latitude ?? ""}`,
    poiId: a.poiId ?? "", poiName: a.poi ?? "", prov: a.prov ?? "",
  };
}

export interface ForkPublishInput {
  /** 原商品：发布成功后记对应关系（中介用） */
  source: { itemId: string; sellerId: string; seller: string };
  draft: ForkDraft;
  /** 要发的图（源图地址），第一张做主图 */
  images: string[];
}

/** 发布到这个号；返回新商品 ID。地址先查（便宜、缺了就发不了），再传图、推类目、发布 */
export async function publishFork(account: Account, input: ForkPublishInput): Promise<{ itemId: string; warnings: string[] }> {
  if (input.images.length === 0) throw new Error("至少要一张图");
  const address = await defaultAddress(account);
  const images: ForkImage[] = [];
  for (const url of input.images.slice(0, 9)) images.push(await uploadImage(account, url));
  const warnings: string[] = [];
  const skus = [];
  for (const sku of input.draft.skus) {
    let uploadedUrl = "";
    if (sku.imageUrl) {
      try {
        uploadedUrl = (await uploadImage(account, sku.imageUrl)).url;
      } catch (error) {
        warnings.push(`规格「${sku.propertyList.map((p) => p.valueText).join(" / ")}」的图没传上去：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    skus.push({ ...sku, uploadedUrl });
  }
  const uniqueCode = forkUniqueCode();
  const recommend = await callAs(account, "mtop.taobao.idle.kgraph.property.recommend", categoryRequest(input.draft.title, images, uniqueCode), "2.0", "a21ybx.publish.0.0");
  const { category, labels } = parseForkCategory(recommend);
  if (!category.catId) throw new Error("闲鱼没推出类目：换个更具体的标题再试");
  const payload = buildForkPayload({ ...input.draft, skus }, { images, category, labels, address, uniqueCode });
  const res = await callAs(account, "mtop.idle.pc.idleitem.publish", payload, "1.0", "a21ybx.publish.0.0");
  const itemId = String((res.data as Record<string, unknown> | undefined)?.itemId ?? "");
  invalidateXianyuItems(account.id);
  if (itemId) {
    const mapping = listingFromPublish(account.id, itemId, input.source, input.draft, Date.now());
    saveListing(mapping.listing, mapping.skus);
    storeProfile(account.id, itemId, profileFromListing(input.draft));
  }
  log.info("Xianyu", `${account.id} fork 发布了「${input.draft.title}」→ ${itemId || "（响应里没有商品 ID）"}`);
  return { itemId, warnings };
}

/** 这个商品还没资料就存上；已经有（你手写的）就不动。返回存没存 */
function storeProfile(accountId: string, itemId: string, profile: XianyuItemProfile): boolean {
  const config = loadXianyuReplyConfig(accountId);
  if (hasItemProfile(config.bp, itemId)) return false;
  saveXianyuReplyConfig(accountId, { ...config, bp: { ...config.bp, items: { ...config.bp.items, [itemId]: profile } } });
  return true;
}

/** 商品没写资料：读它在闲鱼上的标题、描述、规格当资料存上（客服页能看到、能改） */
export async function fillItemProfile(account: Account, itemId: string): Promise<boolean> {
  if (hasItemProfile(loadXianyuReplyConfig(account.id).bp, itemId)) return false;
  return storeProfile(account.id, itemId, profileFromListing(await readForkSource(account, itemId)));
}

/** 用 bp 按你的说话风格改写标题和描述（只写原文有的事实） */
export async function rewriteForkCopy(account: Account, source: ForkSource): Promise<{ title: string; desc: string }> {
  const { bp } = loadXianyuReplyConfig(account.id);
  // 模型偶尔吐工具调用或不按格式答：最多问 3 次
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await askBpOnce(bp, rewriteSystem(bp.common), rewriteMessage(source), undefined, true);
    const result = answer.ok ? parseRewrite(answer.text ?? "") : null;
    if (result) return result;
    last = answer.ok ? "回答读不懂" : answer.error;
  }
  throw new Error(`bp 没改写成（试了 3 次）：${last}`);
}
