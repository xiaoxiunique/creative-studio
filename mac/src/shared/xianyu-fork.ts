/// 闲鱼「fork」：照着别人的同款商品在自己号上发一个。纯逻辑（认链接、读详情、拼发布 body、取类目），
/// 主进程（platforms/xianyu/fork.ts）负责调接口、传图、发布。接口形状照 reverse/web/xianyu/forkbot（item.py），
/// 差别：图片原样传到自己号上，不做裁边 / 缩放这类躲查重的处理；撞风控就停下说清楚，不换匿名会话绕。

import type { XianyuItemProfile } from "./types";
import { applyMarkup, type MarkupRule } from "./broker";

export const FORK_TITLE_MAX = 30;

export interface ForkImage {
  url: string;
  width: number;
  height: number;
}

export interface ForkSkuProperty {
  propertyText: string;
  valueText: string;
}

export interface ForkSku {
  /** 和发布接口要的形状一样，最多两维 */
  propertyList: ForkSkuProperty[];
  priceInCent: number;
  quantity: number;
  /** 源商品这一档的图 */
  imageUrl: string;
  /** 传到自己号上之后的地址；空就不带规格图 */
  uploadedUrl?: string;
  /** 原商品这一档的规格值（「 / 」连起来）：改了名也知道对应原商品哪一档 */
  sourceKey?: string;
}

export interface ForkSource {
  itemId: string;
  title: string;
  desc: string;
  /** 元；读不出来是 null（面议） */
  price: number | null;
  images: ForkImage[];
  skus: ForkSku[];
  seller: string;
  sellerId: string;
}

export type ForkDeliveryChoice = "包邮" | "按距离计费" | "一口价" | "无需邮寄";

export interface ForkDraft {
  title: string;
  desc: string;
  /** 元；没规格时用 */
  price: number | null;
  skus: ForkSku[];
  delivery: { choice: ForkDeliveryChoice; postPrice?: number; selfPickup?: boolean };
}

// —— 认链接 ——

/** 纯数字、goofish 商品链接、分享页里的 itemId / id；只有 m.tb.cn 短链的返回 null，交给主进程展开 */
export function itemIdFrom(text: string): string | null {
  const value = text.trim();
  if (/^\d{8,}$/.test(value)) return value;
  const match = /goofish\.com\/item\?[^\s"'<>]*?\b(?:itemId|id)=(\d{8,})/.exec(value) ?? /[?&]itemId=(\d{8,})/.exec(value);
  return match ? match[1] : null;
}

export function shortLinkOf(text: string): string | null {
  return /https?:\/\/m\.tb\.cn\/[^\s"'<>]+/.exec(text)?.[0] ?? null;
}

// —— 读详情（mtop.taobao.idle.pc.detail）——

type Json = Record<string, any>;
const isObj = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** 按候选键名广度优先找：浅层是主商品，深层多是推荐位 */
function search(node: unknown, keys: string[], wantString = true): unknown {
  let level: unknown[] = [node];
  while (level.length) {
    const next: unknown[] = [];
    for (const current of level) {
      if (isObj(current)) {
        for (const key of keys) {
          const value = current[key];
          if (wantString ? typeof value === "string" && value.trim() : value !== undefined && value !== null) return value;
        }
        next.push(...Object.values(current));
      } else if (Array.isArray(current)) {
        next.push(...current);
      }
    }
    level = next;
  }
  return undefined;
}

const int = (value: unknown) => {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? n : 0;
};

export function extractForkSource(detail: unknown, itemId: string): ForkSource {
  const data = isObj(detail) && isObj(detail.data) ? detail.data : detail;
  const title = search(data, ["title", "itemTitle", "subject", "mainTitle"]);
  if (typeof title !== "string") throw new Error("没读到标题：商品详情的格式可能变了");
  const desc = search(data, ["desc", "description", "itemDesc", "content", "detailDesc"]);

  // 只认结构化的 imageInfos：响应里到处是横幅、图标这类界面素材
  const infos = search(data, ["imageInfos", "imageInfoDOList"], false);
  const images = (Array.isArray(infos) ? infos : [])
    .filter((info): info is Json => isObj(info) && typeof info.url === "string" && Boolean(info.url))
    .map((info) => ({ url: String(info.url), width: int(info.widthSize), height: int(info.heightSize), major: Boolean(info.major) }))
    .sort((a, b) => Number(b.major) - Number(a.major))
    .map(({ major: _major, ...image }) => image);
  if (images.length === 0) throw new Error("没读到商品图：商品详情的格式可能变了");

  // 没规格的商品根本没有 skuList 键
  const list = search(data, ["skuList", "idleItemSkuList"], false);
  const skus: ForkSku[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (!isObj(entry)) continue;
    const propertyList = (Array.isArray(entry.propertyList) ? entry.propertyList : [])
      .filter(isObj)
      .map((prop) => ({ propertyText: String(prop.propertyText ?? "").trim(), valueText: String(prop.valueText ?? "").trim() }))
      .filter((prop) => prop.propertyText && prop.valueText);
    if (propertyList.length === 0) continue;
    skus.push({
      propertyList,
      priceInCent: int(entry.priceInCent ?? entry.price),
      quantity: int(entry.quantity ?? (isObj(entry.features) ? entry.features.idleOriginalQuantity : 0)),
      imageUrl: isObj(entry.propertyImage) ? String(entry.propertyImage.url ?? "") : "",
      sourceKey: propertyList.map((prop) => prop.valueText).join(" / "),
    });
  }

  const rawPrice = search(data, ["soldPrice", "price", "currentPrice", "auctionPrice"], false);
  const price = rawPrice === undefined ? null : Number(String(rawPrice).replace(/[¥,]/g, "").trim());
  const seller = isObj(data) && isObj(data.sellerDO) ? String(data.sellerDO.nick ?? "") : "";
  const sellerId = isObj(data) && isObj(data.sellerDO) && data.sellerDO.sellerId != null ? String(data.sellerDO.sellerId) : "";
  return {
    itemId, title: title.trim(), desc: typeof desc === "string" ? desc.trim() : title.trim(),
    price: price !== null && Number.isFinite(price) ? price : null, images, skus, seller, sellerId,
  };
}

// —— 发布（mtop.idle.pc.idleitem.publish）——

export interface ForkCategory {
  catId: string;
  catName: string;
  channelCatId: string;
  tbCatId: string;
}

export interface ForkPublishContext {
  /** 已经传到自己号上的图，第一张是主图 */
  images: ForkImage[];
  category: ForkCategory;
  labels: Json[];
  address: Json;
  uniqueCode: string;
}

const imageInfo = (image: ForkImage, major: boolean) => ({
  extraInfo: { isH: "false", isT: "false", raw: "false" },
  isQrCode: false, url: image.url, heightSize: image.height, widthSize: image.width, major, type: 0, status: "done",
});

export function buildForkPayload(draft: ForkDraft, context: ForkPublishContext): Json {
  if ([...draft.title].length > FORK_TITLE_MAX) throw new Error(`标题 ${[...draft.title].length} 字，闲鱼最多 ${FORK_TITLE_MAX} 字`);
  const fee: Json = { canFreeShipping: false, supportFreight: false, onlyTakeSelf: false };
  switch (draft.delivery.choice) {
    case "包邮":
      fee.canFreeShipping = true;
      fee.supportFreight = true;
      break;
    case "按距离计费":
      fee.supportFreight = true;
      fee.templateId = "-100";
      break;
    case "一口价":
      if (draft.delivery.postPrice === undefined) throw new Error("运费选「一口价」要填邮费");
      fee.supportFreight = true;
      fee.postPriceInCent = String(Math.round(draft.delivery.postPrice * 100));
      fee.templateId = "0";
      break;
    case "无需邮寄":
      fee.templateId = "0";
      break;
  }
  if (draft.delivery.selfPickup) fee.onlyTakeSelf = true;

  const payload: Json = {
    freebies: false, itemTypeStr: "b", quantity: "1", simpleItem: "true",
    imageInfoDOList: context.images.map((image, index) => imageInfo(image, index === 0)),
    itemTextDTO: { desc: draft.desc, title: draft.title, titleDescSeparate: false },
    itemLabelExtList: context.labels,
    itemPriceDTO: {},
    userRightsProtocols: [{ enable: false, serviceCode: "SKILL_PLAY_NO_MIND" }],
    itemPostFeeDTO: fee,
    itemAddrDTO: context.address,
    defaultPrice: false,
    itemCatDTO: context.category,
    uniqueCode: context.uniqueCode,
    sourceId: "pcMainPublish", bizcode: "pcMainPublish", publishScene: "pcMainPublish",
  };
  if (draft.skus.length > 0) {
    // 多规格：价格逐档走 itemSkuList（字符串，分），itemPriceDTO 留空
    payload.itemSkuList = draft.skus.map((sku) => ({ priceInCent: String(sku.priceInCent), quantity: sku.quantity, propertyList: sku.propertyList }));
    // 两维规格的图是按组合存的，归不到单个值上，只有单维带图
    const skuImages = draft.skus
      .filter((sku) => sku.uploadedUrl && sku.propertyList.length === 1)
      .map((sku) => ({ property: sku.propertyList[0], url: sku.uploadedUrl }));
    if (skuImages.length) payload.propertyImageList = skuImages;
  } else if (draft.price !== null) {
    payload.itemPriceDTO.priceInCent = String(Math.round(draft.price * 100));
  } else {
    payload.defaultPrice = true;
  }
  return payload;
}

/** mtop.taobao.idle.kgraph.property.recommend 的请求体：按标题 + 图推类目 */
export function categoryRequest(title: string, images: ForkImage[], uniqueCode: string): Json {
  return {
    title, lockCpv: false, multiSKU: false, publishScene: "mainPublish", scene: "newPublishChoice", description: title,
    imageInfos: images.map((image) => imageInfo(image, true)), uniqueCode,
  };
}

/** 推荐结果里的类目和已选标签；推不出唯一类目时退到「分类」卡（propertyId -10000）里默认选中的那个 */
export function parseForkCategory(response: unknown): { category: ForkCategory; labels: Json[] } {
  const data: Json = isObj(response) && isObj(response.data) ? response.data : {};
  const predict: Json = isObj(data.categoryPredictResult) ? data.categoryPredictResult : {};
  const pick = (value: Json): ForkCategory => ({
    catId: String(value.catId ?? ""), catName: String(value.catName ?? ""),
    channelCatId: String(value.channelCatId ?? ""), tbCatId: String(value.tbCatId ?? ""),
  });
  let category = pick(predict);
  const labels: Json[] = [];
  let clicked: Json | null = null;
  for (const card of Array.isArray(data.cardList) ? data.cardList : []) {
    const cd: Json = isObj(card) && isObj(card.cardData) ? card.cardData : {};
    const value = (Array.isArray(cd.valuesList) ? cd.valuesList : []).find((v: Json) => isObj(v) && v.isClicked);
    if (!value) continue;
    if (cd.propertyId === "-10000" && !clicked) clicked = value;
    labels.push({
      channelCateName: value.catName, valueId: null, channelCateId: value.channelCatId, valueName: null, tbCatId: value.tbCatId,
      subPropertyId: null, labelType: "common", subValueId: null, labelId: null, propertyName: cd.propertyName,
      isUserClick: "1", isUserCancel: null, from: "newPublishChoice", propertyId: cd.propertyId, labelFrom: "newPublish",
      text: value.catName, properties: `${cd.propertyId}##${cd.propertyName}:${value.channelCatId}##${value.catName}`,
    });
  }
  if (category.catId === "" || category.catId === "undefined") category = clicked ? pick(clicked) : category;
  return { category, labels };
}

/** 发布会话唯一码：13 位毫秒时间戳 + 3 位数字 */
export const forkUniqueCode = () => `${Date.now()}${100 + Math.floor(Math.random() * 900)}`;

/** 没手写资料时，拿商品自己的标题、描述、规格当客服资料（bp 照这个答，答不上来再问人 / 原卖家） */
export function profileFromListing(listing: { title: string; desc: string; price: number | null; skus: ForkSku[] }): XianyuItemProfile {
  const lines = [`卖的是：${listing.title}`];
  if (listing.skus.length === 0 && listing.price !== null) lines.push(`价格：${listing.price} 元`);
  if (listing.desc.trim()) lines.push(`商品描述：\n${listing.desc.trim()}`);
  return {
    title: listing.title,
    profile: lines.join("\n"),
    specs: listing.skus.slice(0, 10).map((sku) => ({
      name: sku.propertyList.map((property) => property.valueText).join(" / "),
      price: String(sku.priceInCent / 100),
      note: "",
    })),
  };
}

/** 读到的商品 → fork 草稿：标题截到 30 字，价格和每档都按加价规则加，默认包邮 */
export function forkDraftFrom(source: ForkSource, markup: MarkupRule): ForkDraft {
  return {
    title: source.title.slice(0, FORK_TITLE_MAX),
    desc: source.desc,
    price: source.price === null ? null : applyMarkup(Math.round(source.price * 100), markup) / 100,
    skus: source.skus.map((sku) => ({ ...sku, priceInCent: applyMarkup(sku.priceInCent, markup) })),
    delivery: { choice: "包邮" },
  };
}
