import { describe, expect, test } from "bun:test";
import { cdpCookiesToExport, runningChromes } from "../src/main/chromeImportParse";

describe("runningChromes", () => {
  test("devchrome list --json：只要在运行、端口能连的，名字 + 端口；端口去重", () => {
    const list = [
      { name: "Default Debug", debugPort: 9222, running: true, reachable: true },
      { name: "adobe debug", debugPort: 9222, running: false, reachable: false },
      { name: "general-test", debugPort: 9230, running: true, reachable: true },
      { name: "坏的", debugPort: 9240, running: true, reachable: false },
    ];
    expect(runningChromes(list)).toEqual([{ name: "Default Debug", port: 9222 }, { name: "general-test", port: 9230 }]);
    expect(runningChromes("不是数组")).toEqual([]);
  });
});

describe("cdpCookiesToExport", () => {
  test("CDP 的 Cookie 转成扩展导出的格式：expires → expirationDate（会话 Cookie 不带），sameSite 小写，没点开头的域是 hostOnly", () => {
    expect(cdpCookiesToExport([
      { name: "SAPISID", value: "a", domain: ".youtube.com", path: "/", expires: 1893456000, httpOnly: false, secure: true, sameSite: "None", session: false },
      { name: "__Host-x", value: "b", domain: "studio.youtube.com", path: "/", expires: -1, httpOnly: true, secure: true, session: true },
    ])).toEqual([
      { name: "SAPISID", value: "a", domain: ".youtube.com", path: "/", secure: true, httpOnly: false, hostOnly: false, sameSite: "none", expirationDate: 1893456000 },
      { name: "__Host-x", value: "b", domain: "studio.youtube.com", path: "/", secure: true, httpOnly: true, hostOnly: true },
    ]);
  });
});
