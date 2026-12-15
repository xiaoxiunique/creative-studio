import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { platformLabel } from "../src/renderer/src/creation/rules";
import { platformLogo } from "../src/renderer/src/platformLogo";
import { PLATFORMS } from "../src/shared/types";

test("全部账号平台和历史平台使用与 iOS 相同的独立矢量图标", () => {
  const artwork = new Set<string>();
  for (const { id, label } of PLATFORMS) {
    expect(platformLabel(id)).toBe(label);
    const url = new URL(platformLogo(id));
    expect(url.protocol).toBe("file:");
    const svg = readFileSync(url, "utf8");
    expect(svg).toMatch(/<svg [^>]*viewBox=/);
    expect(svg).toContain("<path");
    expect(svg).not.toMatch(/<(?:image|text|script|foreignObject)\b|\bhref=|data:image/i);
    const catalog = JSON.parse(readFileSync(new URL("Contents.json", url), "utf8"));
    expect(catalog.images[0].filename).toBe(url.pathname.split("/").at(-1));
    expect(catalog.properties["preserves-vector-representation"]).toBe(true);
    expect(catalog.properties["template-rendering-intent"]).toBe("original");
    artwork.add(svg);
  }
  expect(artwork.size).toBe(PLATFORMS.length);
  expect(platformLabel("")).toBe("小红书");
  expect(platformLabel("unrecognized")).toBe("unrecognized");
});
