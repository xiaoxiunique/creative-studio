import { expect, test } from "bun:test";
import { bpMessage, chatKey, type ChatLine } from "../src/shared/xianyu-context";

const buyer = (text: string): ChatLine => ({ who: "buyer", text });
const me = (text: string): ChatLine => ({ who: "me", text });

test("没有前面的聊天：只发买家这句", () => {
  expect(bpMessage([], null, ["在吗"])).toEqual({ message: "在吗", seen: "buyer:在吗" });
});

test("bp 第一次接手：把前面的聊天（规则 / 你手动回的）一起带上", () => {
  const { message } = bpMessage([buyer("在吗"), me("你好，我在的")], null, ["会掉会员吗"]);
  expect(message).toBe("（前面的聊天）\n买家：在吗\n我：你好，我在的\n（买家现在发来）\n会掉会员吗");
});

test("只补 bp 没看过的：从它上次看到的那句之后开始", () => {
  const context = [buyer("在吗"), me("bp 回的话"), buyer("多少钱"), me("199")];
  const { message } = bpMessage(context, chatKey(me("bp 回的话")), ["手机能用吗"]);
  expect(message).toBe("（前面的聊天）\n买家：多少钱\n我：199\n（买家现在发来）\n手机能用吗");
});

test("bp 看过的就是最后一句：不再重复带", () => {
  const { message } = bpMessage([buyer("在吗"), me("在的")], chatKey(me("在的")), ["多少钱"]);
  expect(message).toBe("多少钱");
});

test("同一句话出现多次，从最后一次之后算", () => {
  const context = [me("好的"), buyer("a"), me("好的"), buyer("b")];
  expect(bpMessage(context, chatKey(me("好的")), ["c"]).message).toBe("（前面的聊天）\n买家：b\n（买家现在发来）\nc");
});

test("找不到 bp 看过的那句（太久以前）：带最近 20 条", () => {
  const context = Array.from({ length: 30 }, (_, i) => buyer(`第${i}句`));
  const { message } = bpMessage(context, chatKey(me("很早的话")), ["现在"]);
  expect(message.split("\n").filter((line) => line.startsWith("买家：")).length).toBe(20);
  expect(message).toContain("买家：第29句");
  expect(message).not.toContain("买家：第9句\n");
});

test("买家连发几句合在一起；记下最后一句", () => {
  expect(bpMessage([], null, ["手机能用吗", "华为呢"])).toEqual({ message: "手机能用吗\n华为呢", seen: "buyer:华为呢" });
});

test("系统消息标成「系统」", () => {
  expect(bpMessage([{ who: "other", text: "买家已付款" }], null, ["发货了吗"]).message).toContain("系统：买家已付款");
});
