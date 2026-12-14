import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FORK_TITLE_MAX, buildForkPayload, extractForkSource, itemIdFrom, forkDraftFrom, parseForkCategory, profileFromListing, shortLinkOf, type ForkDraft, type ForkSku,
} from "../src/shared/xianyu-fork";

// forkbot 抓的两份真实 mtop.taobao.idle.pc.detail 响应：单价商品、7 档规格的商品
const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "fixtures/xianyu", name), "utf8"));
const PLAIN = fixture("pc.detail.json");
const SKU = fixture("pc.detail.sku.json");

test("从链接、分享文案、纯数字里认出商品 ID；只有 m.tb.cn 短链的交给主进程去展开", () => {
  expect(itemIdFrom("1072620967365")).toBe("1072620967365");
  expect(itemIdFrom("https://www.goofish.com/item?spm=a&id=1072620967365&categoryId=1")).toBe("1072620967365");
  expect(itemIdFrom("<a href=\"https://h5.m.goofish.com/item?forceFlush=1&itemId=1072620967365&id=1072620967365\">")).toBe("1072620967365");
  const share = "【闲鱼】https://m.tb.cn/h.jHP3jsZ?tk=YZ6m6l8yNWu tG-#22>lD 「快来捡漏【小红薯笔记批量删除、隐藏、导出】」\n点击链接直接打开";
  expect(itemIdFrom(share)).toBeNull();
  expect(shortLinkOf(share)).toBe("https://m.tb.cn/h.jHP3jsZ?tk=YZ6m6l8yNWu");
  expect(itemIdFrom("随便一句话")).toBeNull();
});

test("单价商品：标题、描述、价格、图片（主图在前）、卖家", () => {
  const source = extractForkSource(PLAIN, "1");
  expect(source.title).toBe("Mac mini M4 16G+256G 丐版，持续收，跑模");
  expect(source.desc.length).toBeGreaterThan(0);
  expect(source.price).toBe(3100);
  expect(source.images.length).toBe(1);
  expect(source.images[0].url).toStartWith("http");
  expect(source.skus).toEqual([]);
  expect(source.seller).toBe("修修改改有一天");
});

test("多规格商品：每档的属性（发布接口同款形状）、价格（分）、库存、规格图", () => {
  const source = extractForkSource(SKU, "1085262978631");
  expect(source.skus.length).toBe(7);
  const first = source.skus[0];
  expect(first.propertyList).toEqual([{ propertyText: "款式", valueText: "豆包体验套餐-标准套餐会员30天" }]);
  expect(first.priceInCent).toBe(270);
  expect(first.quantity).toBe(9999);
  expect(first.imageUrl).toContain("alicdn.com");
});

test("响应里没有标题或图片：说清楚读不出来", () => {
  expect(() => extractForkSource({ data: { itemDO: { title: "x" } } }, "1")).toThrow("没读到商品图");
  expect(() => extractForkSource({ data: {} }, "1")).toThrow("没读到标题");
});

const draft = (value: Partial<ForkDraft> = {}): ForkDraft => ({
  title: "标题", desc: "描述", price: 29.9, skus: [], delivery: { choice: "包邮" }, ...value,
});
const images = [{ url: "https://img/1.jpg", width: 800, height: 600 }, { url: "https://img/2.jpg", width: 600, height: 600 }];
const context = { images, category: { catId: "1", catName: "c", channelCatId: "2", tbCatId: "3" }, labels: [], address: { city: "南京" }, uniqueCode: "u1" };

test("单价发布：价格写进 itemPriceDTO（分，字符串），第一张图是主图，包邮", () => {
  const payload = buildForkPayload(draft(), context);
  expect(payload.itemPriceDTO).toEqual({ priceInCent: "2990" });
  expect(payload.imageInfoDOList.map((img: { major: boolean }) => img.major)).toEqual([true, false]);
  expect(payload.itemTextDTO).toEqual({ desc: "描述", title: "标题", titleDescSeparate: false });
  expect(payload.itemPostFeeDTO).toMatchObject({ canFreeShipping: true, supportFreight: true });
  expect(payload.itemAddrDTO).toEqual({ city: "南京" });
  expect(payload.itemSkuList).toBeUndefined();
});

test("多规格发布：逐档 itemSkuList，itemPriceDTO 留空；单维规格带规格图", () => {
  const skus = [
    { propertyList: [{ propertyText: "版本", valueText: "自己账号版" }], priceInCent: 2990, quantity: 99, imageUrl: "", uploadedUrl: "https://img/s1.jpg" },
    { propertyList: [{ propertyText: "版本", valueText: "全包版" }], priceInCent: 19900, quantity: 99, imageUrl: "", uploadedUrl: "" },
  ];
  const payload = buildForkPayload(draft({ skus }), context);
  expect(payload.itemPriceDTO).toEqual({});
  expect(payload.itemSkuList).toEqual([
    { priceInCent: "2990", quantity: 99, propertyList: skus[0].propertyList },
    { priceInCent: "19900", quantity: 99, propertyList: skus[1].propertyList },
  ]);
  expect(payload.propertyImageList).toEqual([{ property: { propertyText: "版本", valueText: "自己账号版" }, url: "https://img/s1.jpg" }]);
});

test("运费：按距离、一口价（要邮费）、无需邮寄、自提", () => {
  expect(buildForkPayload(draft({ delivery: { choice: "按距离计费" } }), context).itemPostFeeDTO).toMatchObject({ supportFreight: true, templateId: "-100" });
  expect(buildForkPayload(draft({ delivery: { choice: "一口价", postPrice: 8 } }), context).itemPostFeeDTO).toMatchObject({ postPriceInCent: "800", templateId: "0" });
  expect(() => buildForkPayload(draft({ delivery: { choice: "一口价" } }), context)).toThrow("邮费");
  expect(buildForkPayload(draft({ delivery: { choice: "无需邮寄", selfPickup: true } }), context).itemPostFeeDTO).toMatchObject({ templateId: "0", onlyTakeSelf: true });
});

test("标题超过 30 字不让发", () => {
  expect(() => buildForkPayload(draft({ title: "字".repeat(FORK_TITLE_MAX + 1) }), context)).toThrow("30");
});

test("类目：用推荐结果；推不出唯一类目时用「分类」卡里默认选中的那个，选中的标签带上", () => {
  const cards = { cardList: [{ cardData: { propertyId: "-10000", propertyName: "分类", valuesList: [
    { isClicked: false, catId: "9", catName: "别的" },
    { isClicked: true, catId: "50", catName: "软件", channelCatId: "51", tbCatId: "52" },
  ] } }] };
  const fallback = parseForkCategory({ data: { categoryPredictResult: { sugShow: true }, ...cards } });
  expect(fallback.category).toEqual({ catId: "50", catName: "软件", channelCatId: "51", tbCatId: "52" });
  expect(fallback.labels[0]).toMatchObject({ propertyId: "-10000", text: "软件", channelCateId: "51", properties: "-10000##分类:51##软件" });
  const predicted = parseForkCategory({ data: { categoryPredictResult: { catId: "7", catName: "虚拟", channelCatId: "8", tbCatId: "9" }, ...cards } });
  expect(predicted.category.catId).toBe("7");
});

// —— 中介：上架前的改写、加价、风险提醒 ——

import { applyMarkup, parseRewrite, riskSignals } from "../src/shared/broker";

const NOTEKEEP_DESC = "小红薯笔记批量删除、隐藏、导出\nNoteKeep 支持：批量删除\n[钉子]拍下，24h自动发资源，虚拟商品一经售出，概不退货。";

test("货源风险提醒：描述里的「资源」「概不退」各一条，说清为什么；干净的描述没有提醒", () => {
  const source = { ...extractForkSource(PLAIN, "1"), desc: NOTEKEEP_DESC };
  const signals = riskSignals(source);
  expect(signals.length).toBe(2);
  expect(signals.join("\n")).toContain("资源");
  expect(signals.join("\n")).toContain("概不退");
  expect(riskSignals({ ...source, title: "官方兑换码", desc: "官方渠道兑换码，拍下发码" })).toEqual([]);
});

test("加价：加固定金额，或按百分比（取整到分）", () => {
  expect(applyMarkup(4900, { kind: "add", cent: 500 })).toBe(5400);
  expect(applyMarkup(4900, { kind: "percent", value: 20 })).toBe(5880);
  expect(applyMarkup(418, { kind: "percent", value: 15 })).toBe(481);
});

test("读详情时记下卖家 ID 和每档原来的规格（改名后也知道对应原商品哪一档）", () => {
  const source = extractForkSource(SKU, "1085262978631");
  expect(source.sellerId).toMatch(/^\d+$/);
  expect(source.skus[0].sourceKey).toBe("豆包体验套餐-标准套餐会员30天");
});

test("规格改了名，发布的是新名字", () => {
  const skus = [{ propertyList: [{ propertyText: "时长", valueText: "3 个月" }], priceInCent: 4900, quantity: 9, imageUrl: "", sourceKey: "3个月 本地投屏" }];
  expect(buildForkPayload(draft({ skus }), context).itemSkuList[0].propertyList).toEqual([{ propertyText: "时长", valueText: "3 个月" }]);
});

test("bp 改写的结果：认 JSON（可以包在代码块里），标题截到 30 字；读不懂返回 null", () => {
  expect(parseRewrite("```json\n{\"title\": \"小红书笔记批量删除导出\", \"desc\": \"一键批量删\"}\n```")).toEqual({ title: "小红书笔记批量删除导出", desc: "一键批量删" });
  expect(parseRewrite(JSON.stringify({ title: "字".repeat(40), desc: "d" }))!.title.length).toBe(30);
  expect(parseRewrite("改不了")).toBeNull();
  expect(parseRewrite("{\"title\": \"\", \"desc\": \"x\"}")).toBeNull();
});

import { listingFromPublish } from "../src/shared/broker";

test("发布成功记对应关系：每档改名后的规格对应原商品哪一档，全是转单；没规格的记一行空规格", () => {
  const source = { itemId: "1058671351480", sellerId: "77", seller: "傲软店" };
  const skus = [
    { propertyList: [{ propertyText: "时长", valueText: "3 个月" }], priceInCent: 5900, quantity: 9, imageUrl: "", sourceKey: "3个月 本地投屏" },
    { propertyList: [{ propertyText: "时长", valueText: "终身" }], priceInCent: 19900, quantity: 9, imageUrl: "", sourceKey: "终身卡 本地投屏" },
  ];
  const { listing, skus: rows } = listingFromPublish("xianyu:me", "9001", source, draft({ skus }), 123);
  expect(listing).toEqual({ myItemId: "9001", accountId: "xianyu:me", sourceItemId: "1058671351480", sourceSellerId: "77", sourceSeller: "傲软店", createdAt: 123 });
  expect(rows.map((row) => [row.skuKey, row.sourceSkuKey, row.mode])).toEqual([["3 个月", "3个月 本地投屏", "transfer"], ["终身", "终身卡 本地投屏", "transfer"]]);
  expect(listingFromPublish("xianyu:me", "9002", source, draft(), 1).skus).toEqual([{ myItemId: "9002", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
});

test("bp 真实回答（描述里有空行）也读得懂", () => {
  const real = "{\"title\":\"小红薯笔记批量删除隐藏导出工具\",\"desc\":\"小红薯笔记批量管理工具。\\n\\n包含：\\n批量删除\\n\\n售后：虚拟商品，售出后不退货\"}";
  expect(parseRewrite(real)).toEqual({ title: "小红薯笔记批量删除隐藏导出工具", desc: "小红薯笔记批量管理工具。\n\n包含：\n批量删除\n\n售后：虚拟商品，售出后不退货" });
});

test("商品资料从商品本身来：标题和描述做资料，每档规格带价格", () => {
  const sku = (values: string[], priceInCent: number): ForkSku => ({
    propertyList: values.map((valueText) => ({ propertyText: "版本", valueText })), priceInCent, quantity: 9, imageUrl: "",
  });
  expect(profileFromListing({ title: "笔记管理工具", desc: "批量删除、隐藏、导出\n电脑用", price: 29, skus: [] })).toEqual({
    title: "笔记管理工具", profile: "卖的是：笔记管理工具\n价格：29 元\n商品描述：\n批量删除、隐藏、导出\n电脑用", specs: [],
  });
  const withSkus = profileFromListing({ title: "月卡", desc: "  ", price: null, skus: [sku(["月卡"], 1500), sku(["年卡", "本地"], 9990)] });
  expect(withSkus.profile).toBe("卖的是：月卡");
  expect(withSkus.specs).toEqual([{ name: "月卡", price: "15", note: "" }, { name: "年卡 / 本地", price: "99.9", note: "" }]);
});

test("fork 草稿：标题截到 30 字，价格和每档都按加价规则加，默认包邮", () => {
  const source = { ...extractForkSource(SKU, "1"), title: "字".repeat(40), price: 10 };
  const draft = forkDraftFrom(source, { kind: "percent", value: 20 });
  expect(draft.title).toBe("字".repeat(FORK_TITLE_MAX));
  expect(draft.price).toBe(12);
  expect(draft.skus.map((sku) => sku.priceInCent)).toEqual(source.skus.map((sku) => Math.round(sku.priceInCent * 1.2)));
  expect(draft.delivery).toEqual({ choice: "包邮" });
  expect(forkDraftFrom({ ...source, price: null }, { kind: "add", cent: 300 }).price).toBeNull();
});
