import { describe, expect, test } from "bun:test";
import { AGENTS, SUGGESTIONS, agentLabel, pollMs, readAgent, shortTime } from "../src/renderer/src/ops/assistantLogic";
import { toAssistant } from "../src/renderer/src/ops/types";

describe("toAssistant", () => {
  test("parses the full shape", () => {
    const s = toAssistant({
      agent: "codex", busy: true, progress: "在看 kandong 的排期",
      messages: [
        { role: "user", text: "这周怎么样", at: "2026-12-15T10:00:00Z" },
        { role: "agent", text: "", at: "2026-12-15T10:00:05Z", status: "working", agent: "codex" },
      ],
    });
    expect(s.agent).toBe("codex");
    expect(s.busy).toBe(true);
    expect(s.progress).toBe("在看 kandong 的排期");
    expect(s.messages).toEqual([
      { role: "user", text: "这周怎么样", at: "2026-12-15T10:00:00Z", status: null, agent: null },
      { role: "agent", text: "", at: "2026-12-15T10:00:05Z", status: "working", agent: "codex" },
    ]);
  });

  test("tolerates junk and drops progress when idle", () => {
    const s = toAssistant({ agent: "gpt", busy: "yes", progress: "x", messages: [{ role: "bot", status: "odd", agent: 1 }] });
    expect(s.agent).toBe("claude");
    expect(s.busy).toBe(false);
    expect(s.progress).toBeNull();
    expect(s.messages[0]).toEqual({ role: "agent", text: "", at: "", status: null, agent: null });
    expect(toAssistant(null)).toEqual({ agent: "claude", busy: false, progress: null, messages: [] });
  });
});

describe("assistant helpers", () => {
  test("polls fast while busy", () => {
    expect(pollMs(true)).toBe(2_000);
    expect(pollMs(false)).toBe(15_000);
  });

  test("agent choice from storage defaults to Claude", () => {
    expect(readAgent("codex")).toBe("codex");
    expect(readAgent("claude")).toBe("claude");
    expect(readAgent(null)).toBe("claude");
    expect(readAgent("junk")).toBe("claude");
    expect(AGENTS.map((a) => a.id)).toEqual(["claude", "codex"]);
    expect(agentLabel("codex")).toBe("Codex");
    expect(agentLabel(null)).toBe("助手");
  });

  test("3–4 non-empty suggestions", () => {
    expect(SUGGESTIONS.length).toBeGreaterThanOrEqual(3);
    expect(SUGGESTIONS.length).toBeLessThanOrEqual(4);
    expect(SUGGESTIONS.every((s) => s.trim().length > 0)).toBe(true);
  });

  test("shortTime formats local time and falls back on bad input", () => {
    const d = new Date(2026, 11, 5, 9, 7);
    expect(shortTime(d.toISOString())).toBe("12-05 09:07");
    expect(shortTime("garbage")).toBe("ge");
  });
});
