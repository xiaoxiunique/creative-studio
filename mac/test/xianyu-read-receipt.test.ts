import { expect, test } from "bun:test";
import { readReceiptReply } from "../src/shared/xianyu-read-receipt";

test("页面要发「已读」回执：拦下来，按同一个 mid 回一个成功；别的帧照常发", () => {
  const read = JSON.stringify({ lwp: "/r/MessageStatus/read", headers: { mid: "8371797047238685 0" }, body: [["3317@goofish"]] });
  expect(JSON.parse(readReceiptReply(read, 1797047238766)!)).toEqual({ headers: { mid: "8371797047238685 0", "server-timestamp": "1797047238766" }, code: 200 });
  expect(readReceiptReply(JSON.stringify({ lwp: "/!", headers: { mid: "1 0" } }), 1)).toBeNull();
  expect(readReceiptReply(JSON.stringify({ lwp: "/r/MessageStatus/listMessageReadStatus", headers: { mid: "2 0" } }), 1)).toBeNull();
  expect(readReceiptReply(JSON.stringify({ lwp: "/r/MessageSend/sendByReceiverScope", headers: { mid: "3 0" }, body: ["/r/MessageStatus/read"] }), 1)).toBeNull();
  expect(readReceiptReply("{坏的", 1)).toBeNull();
});
