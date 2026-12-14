// 测试环境：bun 没有 node:sqlite，换成接口几乎一样的 bun:sqlite；Electron 能力用 fake ports。
import { mock } from "bun:test";
import { Database } from "bun:sqlite";
import { installFakePorts } from "./fake-ports";

Object.defineProperty(process.versions, "chrome", { value: "156.0.0.0", configurable: true });

mock.module("node:sqlite", () => ({ DatabaseSync: Database }));

installFakePorts();
