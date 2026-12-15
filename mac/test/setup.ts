// 测试环境：bun 没有 node:sqlite，换成接口几乎一样的 bun:sqlite；Electron 能力用 fake ports。
import { mock } from "bun:test";
import { Database } from "bun:sqlite";
import { installFakePorts } from "./fake-ports";

Object.defineProperty(process.versions, "chrome", { value: "156.0.0.0", configurable: true });

// node:sqlite 认 `file:…?mode=ro`；bun:sqlite 只有 macOS 系统库认 URI，Linux 上会当成文件名，这里换成 readonly 选项
class DatabaseSync extends Database {
  constructor(file: string, options?: ConstructorParameters<typeof Database>[1]) {
    const uri = /^file:(.*)\?mode=ro$/.exec(file);
    if (uri) super(decodeURI(uri[1]), { readonly: true });
    else super(file, options);
  }
}
mock.module("node:sqlite", () => ({ DatabaseSync }));

installFakePorts();
