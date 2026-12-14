import { useEffect, useState } from "react";
import type { Account, XianyuLogKind, XianyuLogRow } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { invoke } from "./api";
import { IconButton } from "./components";

type Filter = "all" | "ask" | "auto" | "manual" | "problem";

const FILTERS: { value: Filter; label: string; kinds: XianyuLogKind[] }[] = [
  { value: "all", label: "全部", kinds: [] },
  { value: "ask", label: "交给你回", kinds: ["ask", "relay_ask"] },
  { value: "auto", label: "自动回复", kinds: ["rule", "bp", "stall"] },
  { value: "manual", label: "你亲自回", kinds: ["manual"] },
  { value: "problem", label: "出问题的", kinds: ["failed", "dropped"] },
];

const KIND: Record<XianyuLogKind, { label: string; color: string }> = {
  buyer: { label: "买家", color: "#2563eb" },
  system: { label: "系统消息", color: "#71717a" },
  rule: { label: "规则回复", color: "#16a34a" },
  bp: { label: "bp 回复", color: "#16a34a" },
  stall: { label: "先回稍等", color: "#16a34a" },
  ask: { label: "交给你回", color: "#ea580c" },
  manual: { label: "你亲自回", color: "#7c3aed" },
  silent: { label: "bp 没回", color: "#71717a" },
  failed: { label: "没发出去", color: "#dc2626" },
  dropped: { label: "没发（你回过了）", color: "#71717a" },
  relay_ask: { label: "转问原卖家", color: "#ea580c" },
  relay_reply: { label: "原卖家回复", color: "#2563eb" },
  relay_forward: { label: "转述给买家", color: "#16a34a" },
};

const PAGE = 200;
const day = (at: number) => new Date(at).toLocaleDateString([], { month: "2-digit", day: "2-digit", weekday: "short" });
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** 闲鱼回复记录：买家说了什么、怎么处理的（存本机库，重启不丢）。点买家名只看这个会话 */
export function XianyuLog({ account }: { account: Account }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [session, setSession] = useState<string | null>(null);
  const [rows, setRows] = useState<XianyuLogRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kinds = FILTERS.find((item) => item.value === filter)?.kinds ?? [];

  const fetchPage = (before?: number) =>
    invoke<XianyuLogRow[]>("xianyuIm:log", account.id, { limit: PAGE, kinds, session: session ?? undefined, before });

  const reload = () => {
    setError(null);
    void fetchPage()
      .then((page) => { setRows(page); setMore(page.length === PAGE); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  };
  // 换筛选就重读；没往前翻的时候每 10 秒刷新一次最新的
  useEffect(() => {
    reload();
    const timer = setInterval(() => { if (!more) reload(); }, 10_000);
    return () => clearInterval(timer);
  }, [account.id, filter, session, more]);

  const older = () => {
    const last = rows?.[rows.length - 1];
    if (!last) return;
    void fetchPage(last.id).then((page) => { setRows((current) => [...(current ?? []), ...page]); setMore(page.length === PAGE); });
  };

  return (
    <div className="flex flex-col gap-[12px]">
      <div className="flex items-center gap-[10px]">
        <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)}>
          <TabsList>
            {FILTERS.map((item) => <TabsTrigger key={item.value} value={item.value}>{item.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        {session && (
          <Button variant="outline" size="sm" className="h-[26px] text-[11.5px]" onClick={() => setSession(null)}>
            只看「{rows?.[0]?.buyer ?? "这个买家"}」 ×
          </Button>
        )}
        <span className="flex-1" />
        <span className="text-[11.5px] text-fg-muted">{rows ? `${rows.length}${more ? "+" : ""} 条` : ""}</span>
        <IconButton icon="refresh" label="刷新" onClick={reload} />
      </div>

      {error && <div className="text-[12px] text-bad">读记录失败：{error}</div>}
      {rows === null && !error && <div className="py-[20px] text-[12px] text-fg-muted">正在读记录…</div>}
      {rows !== null && rows.length === 0 && (
        <div className="py-[20px] text-[12px] text-fg-muted">还没有记录（0 条）。客服窗口开着时，收到的消息和怎么回的都会记在这里。</div>
      )}

      {rows !== null && rows.length > 0 && (
        <div className="overflow-hidden rounded-[12px] border border-line bg-panel">
          {rows.map((row, index) => {
            const kind = KIND[row.kind] ?? { label: row.kind, color: "#71717a" };
            const newDay = index === 0 || day(rows[index - 1].at) !== day(row.at);
            return (
              <div key={row.id}>
                {newDay && <div className="border-b border-line bg-soft px-[14px] py-[5px] text-[11px] font-medium text-fg-muted">{day(row.at)}</div>}
                <div className="flex items-start gap-[12px] border-b border-line px-[14px] py-[8px] last:border-b-0">
                  <span className="w-[58px] shrink-0 pt-[1px] text-[11px] tabular-nums text-fg-muted">{clock(row.at)}</span>
                  <button className="w-[86px] shrink-0 truncate text-left text-[12px] hover:underline" title={`只看这个会话\n${row.session}`}
                    onClick={() => setSession(row.session)}>{row.buyer}</button>
                  <span className="w-[96px] shrink-0 text-[11.5px] font-medium" style={{ color: kind.color }}>{kind.label}</span>
                  <div className="min-w-0 flex-1">
                    <div className={cn("whitespace-pre-wrap break-words text-[12.5px] leading-[1.55]", row.kind === "buyer" && "font-medium")}>{row.text}</div>
                    {row.note && <div className="mt-[1px] text-[11px] text-fg-muted">{row.note}</div>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {more && <Button variant="outline" size="sm" className="self-center" onClick={older}>再往前看 {PAGE} 条</Button>}
    </div>
  );
}
