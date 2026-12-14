import { describe, expect, test } from "bun:test";
import { DEFAULT_SPEC, createBody, toModel } from "../src/renderer/src/creation/types";

describe("新建项目选模型", () => {
  test("默认模型不传 model，选了别的就带上；model 不混进规格", () => {
    expect(createBody("做个片", [], DEFAULT_SPEC).model).toBe("");
    const body = createBody("做个片", [], { ...DEFAULT_SPEC, model: "go2/deepseek-v4.1-flash" });
    expect(body.model).toBe("go2/deepseek-v4.1-flash");
    expect(JSON.stringify(body.spec)).not.toContain("deepseek");
  });
  test("模型列表读成 id / label", () => {
    expect(toModel({ id: "", label: "默认（claude-opus-5-5）" })).toEqual({ id: "", label: "默认（claude-opus-5-5）" });
    expect(toModel({ id: "go2/deepseek-v4.1-flash" })).toEqual({ id: "go2/deepseek-v4.1-flash", label: "go2/deepseek-v4.1-flash" });
  });
});
