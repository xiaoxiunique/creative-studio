// 照手机 App 的 CreationSpecTests.swift
import { expect, test } from "bun:test";
import { DEFAULT_SPEC, FALLBACK_VOICES, RATIOS, pickVoice, specJson, toVoice } from "../src/renderer/src/creation/types";

test("默认是自由发挥、3:4、服务端的默认配音", () => {
  // 空的 voice 是服务端默认：仓库列出的第一个
  expect(specJson(DEFAULT_SPEC)).toEqual({ style: "free", ratio: "3:4", voice: "" });
  expect(RATIOS).toEqual(["3:4", "9:16", "16:9"]);
});

test("配音来自服务端，先选第一个", () => {
  const voices = [{ id: "manbo", title: "曼波", summary: "Fish Audio" }, { id: "none", title: "不要配音" }].map(toVoice);
  expect(voices.map((v) => v.title)).toEqual(["曼波", "不要配音"]);
  expect(voices[1].summary).toBe("");
  expect(pickVoice("", voices)).toBe("manbo");
  expect(pickVoice("none", voices)).toBe("none");
  expect(pickVoice("xiaoxiao", voices)).toBe("manbo"); // 仓库里已经没有的配音
  expect(pickVoice("xiaoxiao", [])).toBe("xiaoxiao"); // 列表空就保留
});

test("选了风格就按 id 发", () => {
  expect(specJson({ style: "dev-dark", ratio: "9:16", voice: "manbo" })).toEqual({ style: "dev-dark", ratio: "9:16", voice: "manbo" });
});

test("拉不到配音时用手机上的备用列表", () => {
  expect(FALLBACK_VOICES).toEqual([
    { id: "xiaoxiao", title: "晓晓（女）", summary: "edge-tts" },
    { id: "yunxi", title: "云希（男）", summary: "edge-tts" },
    { id: "none", title: "不要配音", summary: "" },
  ]);
});
