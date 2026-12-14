import { useEffect, useState } from "react";
import type { Account, XianyuItem } from "@shared/types";
import type { BrokerListing, BrokerOrder, BrokerSettings, BrokerSku, BrokerTodo, MarkupRule, SupplyMode } from "@shared/broker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { invoke } from "./api";
import { IconButton } from "./components";

type Sku = BrokerSku & { stock: number };
interface Overview {
  todos: BrokerTodo[];
  listings: { listing: BrokerListing; skus: Sku[] }[];
  orders: BrokerOrder[];
}

const MODE: Record<SupplyMode, string> = { transfer: "转单（没货）", reusable: "可重复发", stock: "库存（一码一用）" };
const STATE: Record<BrokerOrder["state"], { label: string; color: string }> = {
  queued: { label: "排队等付款", color: "text-fg-muted" },
  waiting_payment: { label: "等你付款", color: "text-warn" },
  paid: { label: "付了等发货", color: "text-brand" },
  delivered: { label: "已交付", color: "text-ok" },
  needs_you: { label: "要你处理", color: "text-bad" },
};
const H = "mb-[8px] flex items-baseline gap-[8px] text-[13px] font-semibold";
const SUB = "text-[11.5px] font-normal text-fg-muted";
const CARD = "overflow-hidden rounded-[12px] border border-line bg-panel";
const yuan = (cent: number) => (cent / 100).toFixed(2);
const when = (at: number | null) => (at ? new Date(at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** 闲鱼「中介」：待办（去付款、分类、要你处理…）、每个商品每档的货源、订单、设置。10 秒刷新 */
export function XianyuBroker({ account, accounts }: { account: Account; accounts: Account[] }) {
  const [data, setData] = useState<Overview | null>(null);
  const [items, setItems] = useState<XianyuItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () => void invoke<Overview>("xianyuBroker:overview", account.id).then(setData).catch((reason) => setError(message(reason)));
  useEffect(() => {
    load();
    void invoke<XianyuItem[]>("xianyuIm:items", account.id).then(setItems).catch(() => {});
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, [account.id]);

  const act = (channel: string, ...args: unknown[]) => void invoke(channel, ...args).then(load).catch((reason) => setError(message(reason)));
  const titleOf = (myItemId: string) => items.find((item) => item.id === myItemId)?.title ?? `商品 ${myItemId}`;

  if (!data) return <div className="py-[20px] text-[12px] text-fg-muted">{error ?? "正在读…"}</div>;
  return (
    <div className="flex flex-col gap-[22px]">
      {error && <div className="rounded-[9px] bg-fill-bad px-[10px] py-[8px] text-[12px] text-bad">{error}</div>}

      <section>
        <h3 className={H}>待办 <span className={SUB}>{data.todos.length} 件</span></h3>
        {data.todos.length === 0 ? <div className="text-[12px] text-fg-muted">没有要你处理的（0 件）。</div> : (
          <div className="flex flex-col gap-[8px]">
            {data.todos.map((todo, index) => (
              <div key={`${todo.kind}-${todo.orderId ?? todo.myItemId ?? index}`} className="flex items-center gap-[10px] rounded-[12px] border border-warn/30 bg-fill-warn px-[14px] py-[10px] text-[12.5px]">
                <span className="min-w-0 flex-1">{todo.text}</span>
                {todo.kind === "pay" && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => act("xianyuBroker:openSource", account.id, todo.orderId)}>打开原商品</Button>
                    <Button size="sm" onClick={() => act("xianyuBroker:markPaid", todo.orderId)}>我付好了</Button>
                  </>
                )}
                {todo.kind === "classify" && (
                  <>
                    <Button size="sm" onClick={() => act("xianyuBroker:classify", todo.orderId, "reusable")}>能重复发</Button>
                    <Button variant="outline" size="sm" onClick={() => act("xianyuBroker:classify", todo.orderId, "once")}>一次性的码</Button>
                    <Button variant="ghost" size="sm" onClick={() => act("xianyuBroker:classify", todo.orderId, "unsure")}>不确定</Button>
                  </>
                )}
                {todo.kind === "needs_you" && <Button variant="outline" size="sm" onClick={() => act("xianyuBroker:resolve", todo.orderId)}>处理好了</Button>}
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 className={H}>商品与货源 <span className={SUB}>{data.listings.length} 个 fork 来的商品 · 每档规格各自一个货源方式</span></h3>
        {data.listings.length === 0 ? <div className="text-[12px] text-fg-muted">还没有（0 个）。在「商品」页用「Fork 同款」发布后会出现在这里。</div> : (
          <div className="flex flex-col gap-[10px]">
            {data.listings.map((row) => (
              <div key={row.listing.myItemId} className={CARD}>
                <div className="border-b border-line px-[14px] py-[8px] text-[12.5px]">
                  <b>{titleOf(row.listing.myItemId)}</b>
                  <span className="ml-[8px] text-[11.5px] text-fg-muted">原卖家「{row.listing.sourceSeller}」· 原商品 {row.listing.sourceItemId}</span>
                </div>
                {row.skus.map((sku) => <SkuRow key={sku.skuKey} sku={sku} act={act} />)}
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 className={H}>订单 <span className={SUB}>{data.orders.length} 单 · 利润 ¥{yuan(data.orders.filter((o) => o.state === "delivered").reduce((sum, o) => sum + o.priceCent - o.costCent, 0))}</span></h3>
        {data.orders.length === 0 ? <div className="text-[12px] text-fg-muted">还没有（0 单）。</div> : (
          <div className={CARD}>
            {data.orders.map((o) => (
              <div key={o.orderId} className="flex items-center gap-[10px] border-b border-line px-[14px] py-[8px] text-[12px] last:border-b-0">
                <span className="w-[88px] shrink-0 tabular-nums text-fg-muted">{when(o.createdAt)}</span>
                <span className="min-w-0 flex-1 truncate" title={o.orderId}>{titleOf(o.myItemId)}{o.skuKey ? ` · ${o.skuKey}` : ""} × {o.quantity}</span>
                <span className="w-[72px] shrink-0 text-fg-muted">{MODE[o.mode].slice(0, 4)}</span>
                <span className={cn("w-[72px] shrink-0", STATE[o.state].color)} title={o.reason ?? ""}>{STATE[o.state].label}</span>
                <span className="w-[120px] shrink-0 text-right tabular-nums">¥{yuan(o.priceCent)}{o.costCent ? ` − ${yuan(o.costCent)}` : ""}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <BrokerSettingsCard account={account} accounts={accounts} />
    </div>
  );
}

function SkuRow({ sku, act }: { sku: Sku; act: (channel: string, ...args: unknown[]) => void }) {
  const [content, setContent] = useState(sku.content ?? "");
  const [codes, setCodes] = useState("");
  return (
    <div className="flex flex-col gap-[6px] border-b border-line px-[14px] py-[8px] last:border-b-0">
      <div className="flex items-center gap-[10px] text-[12.5px]">
        <span className="min-w-0 flex-1">{sku.skuKey || "（没有规格）"}<span className="ml-[6px] text-[11px] text-fg-muted">原：{sku.sourceSkuKey || "—"}</span></span>
        {sku.mode === "stock" && <span className={cn("text-[11.5px]", sku.stock <= 2 ? "text-bad" : "text-fg-muted")}>库存 {sku.stock} 个</span>}
        <Select value={sku.mode} onValueChange={(mode) => act("xianyuBroker:setMode", sku.myItemId, sku.skuKey, mode, mode === "reusable" ? content : null)}>
          <SelectTrigger className="h-[28px] w-[140px] text-[12px]"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{(Object.keys(MODE) as SupplyMode[]).map((mode) => <SelectItem key={mode} value={mode}>{MODE[mode]}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </div>
      {sku.mode === "reusable" && (
        <div className="flex items-start gap-[8px]">
          <Textarea value={content} onChange={(e) => setContent(e.target.value)} className="min-h-[52px] flex-1 text-[12px]" placeholder="每单都发给买家的内容（网盘链接、下载地址、教程）" />
          <Button variant="outline" size="sm" disabled={!content.trim() || content === sku.content} onClick={() => act("xianyuBroker:setMode", sku.myItemId, sku.skuKey, "reusable", content)}>保存</Button>
        </div>
      )}
      {sku.mode === "stock" && (
        <div className="flex items-start gap-[8px]">
          <Textarea value={codes} onChange={(e) => setCodes(e.target.value)} className="min-h-[52px] flex-1 text-[12px]" placeholder="粘贴码，一行一个（重复的不会加两次）" />
          <Button variant="outline" size="sm" disabled={!codes.trim()} onClick={() => { act("xianyuBroker:addCodes", sku.myItemId, sku.skuKey, codes); setCodes(""); }}>加进库存</Button>
        </div>
      )}
    </div>
  );
}

function BrokerSettingsCard({ account, accounts }: { account: Account; accounts: Account[] }) {
  const [settings, setSettings] = useState<BrokerSettings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => void invoke<BrokerSettings>("xianyuBroker:settings", account.id).then(setSettings), [account.id]);
  if (!settings) return null;
  const save = (value: BrokerSettings) => {
    setSettings(value);
    void invoke("xianyuBroker:saveSettings", account.id, value).then(() => setSaved(true));
  };
  const markup = settings.markup;
  const amount = markup.kind === "add" ? markup.cent / 100 : markup.value;
  const others = accounts.filter((a) => a.platform === "xianyu" && a.id !== account.id);
  return (
    <section>
      <h3 className={H}>中介设置 {saved && <span className={SUB}>已保存</span>}</h3>
      <div className={cn(CARD, "flex flex-col gap-[10px] px-[14px] py-[12px] text-[12.5px]")}>
        <div className="flex items-center gap-[10px]">
          <span className="w-[120px] shrink-0">去原卖家那里买货用</span>
          <Select value={settings.buyerAccountId ?? "self"} onValueChange={(value) => save({ ...settings, buyerAccountId: value === "self" ? null : value })}>
            <SelectTrigger className="h-[28px] w-[220px] text-[12px]"><SelectValue /></SelectTrigger>
            <SelectContent><SelectGroup>
              <SelectItem value="self">这个号自己（{account.nickname}）</SelectItem>
              {others.map((a) => <SelectItem key={a.id} value={a.id}>{a.nickname}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
          {others.length === 0 && <span className="text-[11.5px] text-fg-muted">薯薯里只有这一个闲鱼号（0 个别的号）</span>}
        </div>
        <div className="flex items-center gap-[10px]">
          <span className="w-[120px] shrink-0">fork 时默认加价</span>
          <Select value={markup.kind} onValueChange={(kind) => save({ ...settings, markup: kind === "add" ? { kind: "add", cent: 500 } : { kind: "percent", value: 20 } as MarkupRule })}>
            <SelectTrigger className="h-[28px] w-[110px] text-[12px]"><SelectValue /></SelectTrigger>
            <SelectContent><SelectGroup><SelectItem value="percent">按百分比</SelectItem><SelectItem value="add">加固定金额</SelectItem></SelectGroup></SelectContent>
          </Select>
          <Input className="h-[28px] w-[80px] text-[12px]" value={amount}
            onChange={(e) => {
              const n = Math.max(0, Number(e.target.value) || 0);
              save({ ...settings, markup: markup.kind === "add" ? { kind: "add", cent: Math.round(n * 100) } : { kind: "percent", value: n } });
            }} />
          <span className="text-fg-muted">{markup.kind === "add" ? "元" : "%"}</span>
          <IconButton icon="refresh" label="重新读" onClick={() => void invoke<BrokerSettings>("xianyuBroker:settings", account.id).then(setSettings)} />
        </div>
      </div>
    </section>
  );
}
