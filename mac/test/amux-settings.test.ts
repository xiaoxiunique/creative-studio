import { expect, test } from "bun:test";
import { amuxTarget, parseAmuxUrl } from "../src/renderer/src/workbench/amuxSettings";

test("amux 地址：去空白和末尾斜杠，只收 http / https", () => {
  expect(parseAmuxUrl(" http://127.0.0.1:8787/ ")).toBe("http://127.0.0.1:8787");
  expect(parseAmuxUrl("https://mac.local:8787//")).toBe("https://mac.local:8787");
  expect(parseAmuxUrl("http://10.0.0.2:8787/base")).toBe("http://10.0.0.2:8787/base");
  expect(parseAmuxUrl("127.0.0.1:8787")).toBeNull();
  expect(parseAmuxUrl("ws://127.0.0.1:8787")).toBeNull();
  expect(parseAmuxUrl("")).toBeNull();
  expect(parseAmuxUrl("http://")).toBeNull();
});

test("地址或令牌变了连接目标才变（其他设置不影响）", () => {
  const base = { amuxUrl: "http://127.0.0.1:8787", amuxToken: "", cdpPort: 9251 };
  const otherPort = { ...base, cdpPort: 9241 };
  expect(amuxTarget(base)).toBe(amuxTarget(otherPort));
  expect(amuxTarget(base)).not.toBe(amuxTarget({ ...base, amuxUrl: "http://127.0.0.1:8788" }));
  expect(amuxTarget(base)).not.toBe(amuxTarget({ ...base, amuxToken: "t" }));
});
