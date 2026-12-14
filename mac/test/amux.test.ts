import { describe, expect, test } from "bun:test";
import { amuxHttpUrl, amuxWsUrl, contentTypeFor, countingStream, isAmuxPath, testTarget } from "../src/main/amux";
import { uploadType } from "../src/shared/uploads";

describe("amux 地址", () => {
  test("拼 HTTP 地址，带令牌", () => {
    expect(amuxHttpUrl("http://127.0.0.1:8787/", "/api/creation/projects", "")).toBe("http://127.0.0.1:8787/api/creation/projects");
    expect(amuxHttpUrl("http://127.0.0.1:8787", "/api/key?paneId=%251", "t")).toBe("http://127.0.0.1:8787/api/key?paneId=%251&token=t");
  });
  test("WebSocket 地址换协议", () => {
    expect(amuxWsUrl("http://127.0.0.1:8787", "/terminal/ws", { paneId: "%7", cols: "80" }, ""))
      .toBe("ws://127.0.0.1:8787/terminal/ws?paneId=%257&cols=80");
    expect(amuxWsUrl("https://mac.ts.net", "/ws", {}, "t")).toBe("wss://mac.ts.net/ws?token=t");
  });
  test("按扩展名定 Content-Type", () => {
    expect(contentTypeFor("/a/b.MP4")).toBe("video/mp4");
    expect(contentTypeFor("x.JPEG")).toBe("image/jpeg");
    expect(contentTypeFor("x.heic")).toBe("application/octet-stream");
    expect(contentTypeFor("x.bin")).toBe("application/octet-stream");
  });
  test("只上传 amux 收的类型：jpg / jpeg / png / mov / mp4 / m4v，大小写不论", () => {
    expect(uploadType("/a/b.JPG")).toEqual({ kind: "image", contentType: "image/jpeg" });
    expect(uploadType("/a/b.png")?.kind).toBe("image");
    expect(uploadType("/a/b.M4V")).toEqual({ kind: "video", contentType: "video/x-m4v" });
    expect(uploadType("/a/b.mov")?.contentType).toBe("video/quicktime");
    for (const bad of ["/a/b.heic", "/a/b.gif", "/a/b.webp", "/a/b.pdf", "/a/mp4", "/a/.mp4", "/etc/passwd", "/a.mp4/x"]) {
      expect(uploadType(bad)).toBeNull();
    }
  });
  test("请求路径必须以 / 开头（否则拼出来的地址可能换了主机，令牌就发到别处）", () => {
    expect(isAmuxPath("/api/creation/projects")).toBe(true);
    expect(isAmuxPath("/api/key?paneId=%251")).toBe(true);
    expect(isAmuxPath("@evil.host/x")).toBe(false);
    expect(isAmuxPath("evil.host/x")).toBe(false);
    expect(isAmuxPath(".evil.host/x")).toBe(false);
    expect(isAmuxPath("")).toBe(false);
    expect(isAmuxPath(undefined as unknown as string)).toBe(false);
  });
  test("测试连接用填的地址和令牌（不读、不存设置），地址只收 http(s)", () => {
    expect(testTarget(" http://10.0.0.2:8787/ ", " t ")).toEqual({ base: "http://10.0.0.2:8787", token: "t" });
    expect(testTarget("HTTPS://mac.ts.net", "")).toEqual({ base: "HTTPS://mac.ts.net", token: "" });
    expect(testTarget("file:///x", "")).toBeNull();
    expect(testTarget("127.0.0.1:8787", "")).toBeNull();
    expect(testTarget("http://", "")).toBeNull();
    expect(testTarget(undefined as unknown as string, "")).toBeNull();
  });
  test("上传按块计数，不整个读进内存", async () => {
    const seen: number[] = [];
    const chunks = [new Uint8Array(3), new Uint8Array(5)];
    const out = countingStream((async function* () { yield* chunks; })(), (sent) => seen.push(sent));
    for await (const _ of out) { /* drain */ }
    expect(seen).toEqual([3, 8]);
  });
});
