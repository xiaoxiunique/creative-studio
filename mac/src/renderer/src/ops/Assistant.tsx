/** 运营助手：OpsMode 右边可开合的面板，一个看得到所有选题的对话，由 Claude 或 Codex 驾驶。
 * 它能列计划、看计划、建选题、改选题、给某个选题的运营 AI 传话；做完一轮顺手刷新看板 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bot, RotateCcw, X } from "lucide-react";
import { Md } from "@/components/Md";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { blockInDemo } from "../workbench/DemoNotice";
import { ConfirmAction } from "../components/ConfirmAction";
import { MessageComposer } from "../components/MessageComposer";
import { AI_BUBBLE, MINE_BUBBLE } from "../creation/Cards";
import { AGENTS, AGENT_KEY, OPEN_KEY, SUGGESTIONS, agentLabel, pollMs, readAgent, shortTime } from "./assistantLogic";
import * as client from "./client";
import type { AssistantAgent, AssistantState } from "./types";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 面板开没开，记在 localStorage */
export function useAssistantOpen() {
  const [open, setOpenState] = useState(() => localStorage.getItem(OPEN_KEY) === "1");
  const setOpen = (v: boolean) => {
    setOpenState(v);
    localStorage.setItem(OPEN_KEY, v ? "1" : "0");
  };
  return [open, setOpen] as const;
}

/** header 里开合面板的按钮 */
export function AssistantButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <Button variant={open ? "default" : "outline"} className="h-[32px] px-[14px] text-sm" aria-pressed={open} onClick={onToggle}>
      <Bot />运营助手
    </Button>
  );
}

export function Assistant({ onClose, onSettled }: { onClose: () => void; onSettled: () => void }) {
  const [state, setState] = useState<AssistantState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [agent, setAgentState] = useState<AssistantAgent>(() => readAgent(localStorage.getItem(AGENT_KEY)));
  const setAgent = (a: AssistantAgent) => {
    setAgentState(a);
    localStorage.setItem(AGENT_KEY, a);
  };
  const busy = state?.busy ?? false;

  // 一轮从「在干活」变成「闲了」时刷新看板，让它做的改动马上看得到
  const wasBusy = useRef(false);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const load = useCallback(async () => {
    try {
      const s = await client.assistant();
      setState(s);
      setError(null);
      if (wasBusy.current && !s.busy) settled.current();
      wasBusy.current = s.busy;
    } catch (e) {
      setError(message(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const timer = setInterval(() => void load(), pollMs(busy));
    return () => clearInterval(timer);
  }, [busy, load]);

  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state?.messages.length, busy, state?.progress]);

  const send = async () => {
    const t = text.trim();
    if (!t || busy || sending || blockInDemo()) return;
    setSending(true);
    try {
      await client.askAssistant(t, agent);
      setText("");
      wasBusy.current = true;
      setError(null);
    } catch (e) {
      setError(message(e));
    } finally {
      setSending(false);
    }
    await load();
  };

  const reset = async () => {
    try {
      await client.resetAssistant();
      wasBusy.current = false;
    } catch (e) {
      setError(message(e));
    }
    await load();
  };

  const messages = state?.messages ?? [];
  const working = messages.some((m) => m.status === "working");
  const thinking = state?.progress || "在想…";

  return (
    <aside className="flex w-[400px] shrink-0 flex-col border-l bg-background @max-[960px]:absolute @max-[960px]:inset-y-0 @max-[960px]:right-0 @max-[960px]:z-30 @max-[960px]:shadow-xl">
      <header className="flex shrink-0 items-center gap-2 border-b px-4 pb-2 pt-4 [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
        <h2 className="text-base font-semibold">运营助手</h2>
        <ToggleGroup type="single" variant="outline" size="sm" value={agent} onValueChange={(v) => v && setAgent(v as AssistantAgent)}
          title="下一条消息交给谁">
          {AGENTS.map((a) => <ToggleGroupItem key={a.id} value={a.id} className="px-[10px] text-xs">{a.label}</ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex-1" />
        <ConfirmAction title="开始新对话？" description="现在这段对话会清空，助手已经做的改动不受影响。" action="新对话" onConfirm={() => void reset()}>
          <Button variant="ghost" size="sm" disabled={messages.length === 0 || busy} title={busy ? "它在干活，等它做完" : undefined}>
            <RotateCcw />新对话
          </Button>
        </ConfirmAction>
        <Button variant="ghost" size="icon-sm" aria-label="收起运营助手" onClick={onClose}><X /></Button>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {!state && !error ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />加载中…</div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col gap-3 pt-6">
            <p className="text-sm text-muted-foreground">
              它看得到所有选题，能帮你看排期、建选题、改设置，或者替你给某个选题的运营 AI 带话。试试：
            </p>
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" onClick={() => setText(s)}
                className="rounded-lg border px-3 py-2 text-left text-sm hover:bg-muted">{s}</button>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-[16px]">
            {messages.map((m, k) => m.role === "user" ? (
              <div key={k} className={cn(MINE_BUBBLE, "max-w-[85%] select-text self-end")}>{m.text}</div>
            ) : (
              <div key={k} className="self-start text-sm max-w-full">
                <div className="mb-[4px] text-xs text-muted-foreground tabular-nums">{agentLabel(m.agent)} · {shortTime(m.at)}</div>
                {m.status === "failed" ? (
                  <div className="rounded-md bg-fill-destructive px-[10px] py-[6px] text-destructive">
                    <div className="text-xs font-semibold">这一轮没做完</div>
                    {m.text && <Md className={cn(AI_BUBBLE, "select-text")} text={m.text} />}
                  </div>
                ) : m.text && <Md className={cn(AI_BUBBLE, "select-text")} text={m.text} />}
                {m.status === "working" && (
                  <div className="mt-[4px] flex items-center gap-2 text-muted-foreground"><Spinner />{thinking}</div>
                )}
              </div>
            ))}
            {busy && !working && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{thinking}</div>
            )}
          </div>
        )}
      </div>

      {error && (
        <details className="mx-4 rounded-md bg-fill-destructive px-[10px] py-[6px] text-xs text-destructive wrap-anywhere">
          <summary>{state ? "出错了 · 详情" : "运营助手连不上 · 详情"}</summary>{error}
        </details>
      )}
      <MessageComposer value={text} onChange={(e) => setText(e.target.value)}
        placeholder={busy ? "它在干活，做完了再说" : "比如「这周各选题情况怎么样」"}
        ready={!busy && !sending && !!text.trim()} sending={sending} onSend={() => void send()} />
    </aside>
  );
}
