// 手动跑的线上冒烟测试（不进 bun test）：匿名调闲鱼 mtop，验证签名和令牌换发重签。
import "./setup";
import { asArray, asRecord } from "../src/main/platforms/common";
const xianyu = await import("../src/main/platforms/xianyu/client");
const feed = await xianyu.call(null, "", "mtop.taobao.idlehome.home.webpc.feed");
const cards = asArray(asRecord(feed.data).cardList);
console.log("feed ret:", feed.ret?.[0], "| cards:", cards.length);
const search = await xianyu.call(null, "", "mtop.taobao.idlemtopsearch.pc.search", {
  pageNumber: 1, keyword: "iPhone", fromFilter: false, rowsPerPage: 30, sortValue: "", sortField: "", customDistance: "", gps: "",
  propValueStr: { searchFilter: "" }, customGps: "", searchReqFromPage: "pcSearch", extraFilterValue: "", userPositionJson: "",
}, "1.0", "a21ybx.search.0.0");
const items = asArray(asRecord(search.data).resultList).map(xianyu.searchItemFrom).filter(Boolean);
console.log("search ret:", search.ret?.[0], "| items:", items.length, "| first:", items[0]?.title?.slice(0, 20), items[0]?.price);
