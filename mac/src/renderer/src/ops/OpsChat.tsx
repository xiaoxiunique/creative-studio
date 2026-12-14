/** 和选题的运营 AI 说话：它的回复（按 Markdown 排）、你的话；它在干活时先不能发。输入框固定在底下，打开就在最新一条 */
import { useLayoutEffect, useRef, useState } from "react";
import { Md } from "@/components/Md";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { AI_BUBBLE, MINE_BUBBLE } from "../creation/Cards";
import { shouldSend } from "../creation/composing";
import * as client from "./client";
import type { OpsMessage } from "./types";

export function OpsChat({ name, messages, busy, act }: { name: string; messages: OpsMessage[]; busy: boolean; act: (f: () => Promise<unknown>) => Promise<void> }) {
  const [text, setText] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [name, messages.length, busy]);
  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    setText("");
    void act(() => client.say(name, t));
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-[24px] py-[20px]">
        <div className="mx-auto flex max-w-[680px] flex-col gap-[16px]">
          {messages.map((m, k) => m.role === "user" ? (
            <div key={k} className={cn(MINE_BUBBLE, "max-w-[85%] select-text self-end")}>{m.text}</div>
          ) : (
            <div key={k} className="self-start text-[14px]">
              <div className="mb-[4px] text-[12px] text-muted-foreground tabular-nums">运营 · {m.at.slice(5, 16).replace("T", " ")}</div>
              <Md className={cn(AI_BUBBLE, "select-text")} text={m.text} />
            </div>
          ))}
          {busy && <div className="text-[13px] text-muted-foreground">运营 AI 在干活…</div>}
        </div>
      </div>
      <div className="shrink-0 border-t px-[24px] py-[14px]">
        <div className="mx-auto flex max-w-[680px] items-end gap-[8px]">
          <Textarea className="px-[10px] py-[8px] text-[14px] leading-[1.55] md:text-[14px]" rows={2} value={text} placeholder="比如「明天多做点经济」「今天别做战争」" onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (!shouldSend({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
              e.preventDefault();
              send();
            }} />
          <Button className="h-[34px] px-[16px] text-[14px]" disabled={busy || !text.trim()} onClick={send}>发送</Button>
        </div>
        <div className="mx-auto mt-[6px] max-w-[680px] text-[12px] text-muted-foreground">Enter 发送，Shift+Enter 换行</div>
      </div>
    </div>
  );
}
