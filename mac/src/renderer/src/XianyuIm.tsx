import { useEffect, useState, type ReactNode } from "react";
import type { Account, XianyuDayStats, XianyuImStatus, XianyuItem, XianyuItemProfile, XianyuItemSpec, XianyuReplyConfig, XianyuReplyRule } from "@shared/types";
import { DEFAULT_ITEM_PROFILE, newXianyuReplyRule } from "@shared/xianyu-reply";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { invoke } from "./api";
import { IconButton } from "./components";

const OK = "#16a34a";
const IDLE = "#71717a";
const BAD = "#dc2626";

const RULE_TYPES: { value: XianyuReplyRule["matchType"]; label: string; hint: string }[] = [
  { value: "first", label: "首次", hint: "买家在这个会话里的第一句（我方还没说过话）" },
  { value: "system", label: "系统消息", hint: "订单状态、卡片这类不是买家打的字" },
  { value: "fallback", label: "兜底", hint: "没开 bp 时直接发；开了 bp 就只在 bp 答不上来时发" },
];

const time = (at: number | null) => (at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—");

/** 设置页的分组：标题在组外，内容放在一张圆角面板里（macOS 设置的形态） */
function Section({ title, subtitle, action, children, className }: {
  title: string; subtitle?: ReactNode; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-[8px]", className)}>
      <div className="flex items-start gap-[10px] px-[2px]">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold leading-[18px]">{title}</h3>
          {subtitle && <p className="mt-[2px] text-[11.5px] leading-[1.45] text-fg-muted">{subtitle}</p>}
        </div>
        <span className="flex-1" />
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("overflow-hidden rounded-[12px] border border-line bg-panel", className)}>{children}</div>;
}

function Row({ label, hint, children, align = "center" }: {
  label: string; hint?: ReactNode; children: ReactNode; align?: "center" | "start";
}) {
  return (
    <div className={cn("flex gap-[14px] border-b border-line px-[14px] py-[9px] last:border-b-0", align === "center" ? "items-center" : "items-start py-[12px]")}>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] leading-[18px]">{label}</div>
        {hint && <div className="mt-[1px] text-[11.5px] leading-[1.4] text-fg-muted">{hint}</div>}
      </div>
      <div className={cn("flex shrink-0 items-center gap-[8px]", align === "start" && "pt-[1px]")}>{children}</div>
    </div>
  );
}

function StackRow({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-line px-[14px] py-[12px] last:border-b-0">
      <div className="flex items-baseline gap-[8px]">
        <div className="text-[13px]">{label}</div>
        {hint && <div className="text-[11.5px] text-fg-muted">{hint}</div>}
      </div>
      <div className="mt-[8px]">{children}</div>
    </div>
  );
}

/** 左栏：客服窗口的状态、计数和按钮 */
export function XianyuImStatusCard({ account, status, autoReply }: { account: Account; status: XianyuImStatus | null; autoReply: boolean }) {
  const today = useTodayStats(account.id, `${status?.inbound}:${status?.outbound}:${status?.pending}`);
  const open = Boolean(status?.open);
  const live = open && Boolean(status?.injected);
  const loggedOut = open && Boolean(status?.loggedOut);
  const label = !open ? "未打开" : loggedOut ? "没登录，已停" : !status?.injected ? "等待注入" : status.visible ? "窗口显示中" : "后台运行中";
  const color = loggedOut ? BAD : live ? OK : IDLE;
  return (
    <section className="overflow-hidden rounded-[12px] border border-line bg-panel">
      <div className="flex items-center gap-[10px] border-b border-line px-[14px] py-[11px]">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-[6px]">
            <span className="text-[13px] font-semibold">客服</span>
            <span className="inline-flex items-center gap-[5px] text-[11.5px]" style={{ color }}>
              <span className="inline-block size-[7px] rounded-full" style={{ background: color }} />
              {label}
            </span>
          </div>
          <div className="mt-[1px] text-[11px] text-fg-muted">登录态和账号共用，不用再登录</div>
        </div>
      </div>

      <div className="flex flex-col gap-[12px] p-[14px]">
        {loggedOut && (
          <div className="flex flex-col gap-[8px] rounded-[9px] bg-fill-bad px-[10px] py-[8px]">
            <div className="text-[11.5px] leading-[1.5] text-bad">闲鱼网页的登录失效了：收不到消息，自动回复停了。重新登录后客服页会自己刷新恢复。</div>
            <Button size="sm" className="h-[26px] self-start text-[11.5px]" onClick={() => void invoke("login:open", "xianyu", account.id)}>重新登录</Button>
          </div>
        )}

        <div className="flex items-center gap-[8px]">
          {!open && <Button className="h-[30px] flex-1 text-[12.5px]" onClick={() => void invoke("xianyuIm:open", account.id)}>{autoReply ? "在后台开始" : "打开客服窗口"}</Button>}
          {open && (status?.visible
            ? <Button variant="outline" className="h-[30px] flex-1 text-[12.5px]" onClick={() => void invoke("xianyuIm:hide", account.id)}>收到后台</Button>
            : <Button variant="outline" className="h-[30px] flex-1 text-[12.5px]" onClick={() => void invoke("xianyuIm:open", account.id)}>显示窗口</Button>)}
          {open && (
            <>
              <IconButton icon="refresh" label="刷新页面" onClick={() => void invoke("xianyuIm:reload", account.id)} />
              <Button variant="ghost" size="sm" className="text-bad" onClick={() => void invoke("xianyuIm:close", account.id)}>停止</Button>
            </>
          )}
        </div>

        <div className="grid grid-cols-2 gap-[8px]">
          <Stat title="今天收到" value={today?.received ?? 0} note={`最近 ${time(status?.lastMessageAt ?? null)}`} />
          <Stat title="今天自动回复" value={today?.replied ?? 0} note={status?.pending ? `待发 ${status.pending}` : `最近 ${time(status?.lastReplyAt ?? null)}`} />
          <Stat title="交给你回" value={today?.asked ?? 0} note={`你亲自回 ${today?.manual ?? 0}`} />
          <Stat title="未读会话" value={status?.unread ?? 0} note={today?.failed ? `没发出去 ${today.failed}` : undefined} />
        </div>

        {open && <div className="truncate text-[11.5px] text-fg-muted">正在看：{status?.conversation || "没有打开会话"}</div>}
        {status?.lastError && !loggedOut && <div className="break-all text-[11.5px] text-bad">{status.lastError}</div>}
        <div className="text-[11.5px] leading-[1.55] text-fg-muted">
          {autoReply
            ? "自动回复开着：薯薯启动时就在后台打开客服；关窗口只是收到后台，点「停止」才停。"
            : "自动回复关着：客服窗口只是官方网页版，收到的消息会计数，不会代你回复。"}
        </div>
      </div>
    </section>
  );
}

/** 今天的计数从回复记录（本机库）算，重启不清零；客服状态一变就重读，另外每 30 秒读一次（跨天） */
function useTodayStats(accountId: string, changed: string): XianyuDayStats | null {
  const [stats, setStats] = useState<XianyuDayStats | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void invoke<XianyuDayStats>("xianyuIm:stats", accountId).then((value) => { if (alive) setStats(value); }).catch(() => {});
    load();
    const timer = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(timer); };
  }, [accountId, changed]);
  return stats;
}

function Stat({ title, value, note }: { title: string; value: number; note?: string }) {
  return (
    <div className="rounded-[9px] bg-soft px-[10px] py-[7px]">
      <div className="text-[11px] text-fg-muted">{title}</div>
      <div className="text-[18px] font-semibold leading-[22px] tabular-nums">{value}</div>
      {note && <div className="text-[10.5px] text-fg-muted">{note}</div>}
    </div>
  );
}

/** 右栏：自动回复设置。改动要点「保存」才生效；dirty 交给外面（切账号前确认） */
export function XianyuReplySettings({ account, missingItems, onDirtyChange, onEnabledChange }: {
  account: Account; missingItems: string[]; onDirtyChange: (dirty: boolean) => void; onEnabledChange: (enabled: boolean) => void;
}) {
  const [saved, setSaved] = useState<XianyuReplyConfig | null>(null);
  const [config, setConfig] = useState<XianyuReplyConfig | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<{ itemId: string; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    setSaved(null);
    setConfig(null);
    setNotice(null);
    setTestResult(null);
    void invoke<XianyuReplyConfig>("xianyuIm:config", account.id)
      .then((value) => { if (alive) { setSaved(value); setConfig(value); } })
      .catch((error) => { if (alive) setNotice(error instanceof Error ? error.message : String(error)); });
    return () => { alive = false; };
  }, [account.id]);

  const dirty = Boolean(config && saved && JSON.stringify(config) !== JSON.stringify(saved));
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const savedEnabled = saved?.enabled ?? false;
  useEffect(() => onEnabledChange(savedEnabled), [savedEnabled, onEnabledChange]);

  const patch = (value: Partial<XianyuReplyConfig>) => setConfig((current) => current && { ...current, ...value });
  const patchBp = (value: Partial<XianyuReplyConfig["bp"]>) => setConfig((current) => current && { ...current, bp: { ...current.bp, ...value } });
  const patchRule = (id: string, value: Partial<XianyuReplyRule>) => setConfig((current) => current && {
    ...current,
    rules: current.rules.map((rule) => (rule.id === id ? { ...rule, ...value } : rule)),
  });
  const removeRule = (id: string) => setConfig((current) => current && { ...current, rules: current.rules.filter((rule) => rule.id !== id) });
  const addRule = () => setConfig((current) => current && { ...current, rules: [...current.rules, newXianyuReplyRule()] });

  const run = async (body: () => Promise<void>) => {
    setBusy(true);
    try {
      await body();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const save = () => run(async () => {
    if (!config) return;
    const value = await invoke<XianyuReplyConfig>("xianyuIm:saveConfig", account.id, config);
    setSaved(value);
    setConfig(value);
    setNotice(`已保存 ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  });

  const testBp = (itemId: string) => run(async () => {
    if (!config) return;
    setTestResult({ itemId, text: "bp 正在回…" });
    const result = await invoke<{ ok: boolean; text?: string | null; error?: string }>("xianyuIm:testBp", config.bp, itemId);
    setTestResult({ itemId, text: result.ok ? `买家问「你好，在吗？」，bp 回：${result.text}` : `失败：${result.error}` });
  });
  const patchItem = (itemId: string, value: Partial<XianyuItemProfile>) => setConfig((current) => current && {
    ...current,
    bp: { ...current.bp, items: { ...current.bp.items, [itemId]: { ...(current.bp.items[itemId] ?? { title: "", profile: "", specs: [] }), ...value } } },
  });

  if (!config) {
    return (
      <Section title="自动回复" subtitle={notice ?? "正在读取设置…"}>
        <Panel><div className="px-[14px] py-[16px] text-[12px] text-fg-muted">加载中</div></Panel>
      </Section>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-[20px]">
      <div className="sticky top-0 z-10 -mx-[2px] bg-bg/95 px-[2px] pb-[10px] pt-[2px] backdrop-blur">
        <div className="flex items-center gap-[10px] rounded-[12px] border border-line bg-panel px-[14px] py-[10px]">
          <Switch checked={config.enabled} onCheckedChange={(checked) => patch({ enabled: checked })} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold">自动回复{config.enabled ? "开" : "关"}</div>
            <div className="text-[11.5px] text-fg-muted">{dirty ? "有改动还没保存，保存后才生效" : notice ?? "设置存在本机"}</div>
          </div>
          {dirty && <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfig(saved)}>撤销</Button>}
          <Button size="sm" disabled={busy || !dirty} onClick={() => void save()}>保存</Button>
        </div>
      </div>

      <Section title="回复方式">
        <Panel>
          <Row label="回复时段" hint="只在这个时段内自动回复">
            <Input type="time" className="h-[28px] w-[104px] text-[12px]" value={config.timeStart} onChange={(e) => patch({ timeStart: e.target.value })} />
            <span className="text-[12px] text-fg-muted">至</span>
            <Input type="time" className="h-[28px] w-[104px] text-[12px]" value={config.timeEnd} onChange={(e) => patch({ timeEnd: e.target.value })} />
          </Row>
          <Row label="等几秒再回">
            <Input type="number" className="h-[28px] w-[64px] text-[12px]" min={0} max={30} value={config.delaySec} onChange={(e) => patch({ delaySec: Number(e.target.value) || 0 })} />
            <span className="text-[12px] text-fg-muted">秒</span>
          </Row>
          <Row label="同一条规则隔多久再发">
            <Input type="number" className="h-[28px] w-[72px] text-[12px]" min={0} value={Math.round(config.sameReplyIntervalMs / 1000)} onChange={(e) => patch({ sameReplyIntervalMs: (Number(e.target.value) || 0) * 1000 })} />
            <span className="text-[12px] text-fg-muted">秒</span>
          </Row>
        </Panel>
      </Section>

      <Section title="规则" subtitle="系统消息 → 首次 → bp；兜底只在 bp 答不上来时发" action={
        <Button variant="outline" size="sm" onClick={addRule}>+ 加规则</Button>
      }>
        <Panel>
          {config.rules.length === 0
            ? <div className="px-[14px] py-[16px] text-[12px] text-fg-muted">还没有规则（0 条）。加一条首次、系统消息或兜底规则。</div>
            : config.rules.map((rule) => <RuleRow key={rule.id} rule={rule} onPatch={(value) => patchRule(rule.id, value)} onRemove={() => removeRule(rule.id)} />)}
        </Panel>
      </Section>

      <Section title="bp 回复" subtitle="规则答不上来的交给 bp；按买家问的商品拿资料，没写资料的商品不交给 bp" action={
        <Switch checked={config.bp.enabled} onCheckedChange={(checked) => patchBp({ enabled: checked })} />
      }>
        <Panel>
          <Row label="模型" hint="bp 的模型">
            <BpModelSelect value={config.bp.model} onChange={(model) => patchBp({ model })} />
          </Row>
          <Row label="什么时候交给 bp">
            <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={config.bp.fallback ? "rules" : "bp"}
              onValueChange={(value) => value && patchBp({ fallback: value === "rules" })}>
              <ToggleGroupItem value="rules">答不上来发兜底</ToggleGroupItem>
              <ToggleGroupItem value="bp">答不上来也不发</ToggleGroupItem>
            </ToggleGroup>
          </Row>
          <StackRow label="通用资料" hint="说话风格、发货、售后">
            <Textarea value={config.bp.common} onChange={(e) => patchBp({ common: e.target.value })} className="min-h-[92px] text-[12.5px] leading-[1.6]"
              placeholder={"说话风格：很短，只回买家问到的\n售后：不满意包退"} />
          </StackRow>
          <div className="px-[14px] py-[12px]">
            <ItemProfiles account={account} profiles={config.bp.items} missing={missingItems} busy={busy}
              testResult={testResult} onPatch={patchItem} onTest={(itemId) => void testBp(itemId)} />
          </div>
          <div className="border-t border-line px-[14px] py-[9px] text-[11px] text-fg-muted">
            每条交给 bp 的消息都会调一次模型（花钱）；买家只说「好的」「谢谢」这类，bp 会选择不回。
          </div>
        </Panel>
      </Section>
    </div>
  );
}

/** 商品资料：这个号的商品逐个列出，点开写资料、单独测试。有买家在问却没资料的排最前 */
function ItemProfiles({ account, profiles, missing, busy, testResult, onPatch, onTest }: {
  account: Account;
  profiles: Record<string, XianyuItemProfile>;
  missing: string[];
  busy: boolean;
  testResult: { itemId: string; text: string } | null;
  onPatch: (itemId: string, value: Partial<XianyuItemProfile>) => void;
  onTest: (itemId: string) => void;
}) {
  const [items, setItems] = useState<XianyuItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = (refresh = false) => {
    setError(null);
    void invoke<XianyuItem[]>("xianyuIm:items", account.id, refresh)
      .then(setItems)
      .catch((reason) => { setItems([]); setError(reason instanceof Error ? reason.message : String(reason)); });
  };
  useEffect(() => load(), [account.id]);

  const has = (id: string) => Boolean(profiles[id]?.profile.trim() || profiles[id]?.specs.length);
  // 只配置在售商品；已卖出 / 已下架不列，也不要求补资料
  const rows = (items ?? []).filter((item) => item.status === "onSale");
  const sorted = [...rows].sort((a, b) => Number(missing.includes(b.id) && !has(b.id)) - Number(missing.includes(a.id) && !has(a.id)));
  const written = rows.filter((item) => has(item.id)).length;

  return (
    <div className="flex flex-col gap-[6px]">
      <div className="flex items-center gap-[8px]">
        <span className="text-[11.5px] text-fg-muted">商品资料（已写 {written} / {rows.length} 个）</span>
        <span className="flex-1" />
        <IconButton icon="refresh" label="重新读商品" onClick={() => load(true)} />
      </div>
      {items === null && <div className="py-[8px] text-[11.5px] text-fg-muted">正在读这个号的商品…</div>}
      {error && <div className="text-[11.5px] text-bad">读商品失败：{error}</div>}
      {items !== null && rows.length === 0 && !error && <div className="py-[8px] text-[11.5px] text-fg-muted">这个号还没有在售商品（0 个）。</div>}
      <div className="overflow-hidden rounded-[9px] border border-line">
        {sorted.map((item) => {
          const expanded = open === item.id;
          const asked = missing.includes(item.id) && !has(item.id);
          return (
            <div key={item.id} className="border-b border-line last:border-b-0">
              <button className="flex w-full items-center gap-[10px] px-[10px] py-[8px] text-left hover:bg-soft" onClick={() => setOpen(expanded ? null : item.id)}>
                {item.coverUrl
                  ? <img src={item.coverUrl} alt="" className="size-[36px] shrink-0 rounded-[6px] object-cover" />
                  : <div className="size-[36px] shrink-0 rounded-[6px] bg-soft" />}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px]">{item.title || `商品 ${item.id}`}</div>
                  <div className="text-[11px] text-fg-muted">{item.price ? `¥${item.price} · ` : ""}在售</div>
                </div>
                <span className={cn("shrink-0 text-[11px]", has(item.id) ? "text-ok" : asked ? "text-bad" : "text-fg-muted")}>
                  {has(item.id) ? "已写资料" : asked ? "有买家在问，还没写资料" : "还没写资料"}
                </span>
              </button>
              {expanded && (
                <div className="flex flex-col gap-[8px] px-[10px] pb-[10px]">
                  <Textarea value={profiles[item.id]?.profile ?? ""} placeholder={DEFAULT_ITEM_PROFILE} className="min-h-[120px] text-[12.5px] leading-[1.6]"
                    onChange={(e) => onPatch(item.id, { title: item.title, profile: e.target.value })} />
                  <SpecList specs={profiles[item.id]?.specs ?? []} onChange={(specs) => onPatch(item.id, { title: item.title, specs })} />
                  <div className="flex items-center gap-[8px]">
                    <span className="flex-1 break-all text-[11px] text-fg-muted">{testResult?.itemId === item.id ? testResult.text : "商品 ID " + item.id}</span>
                    <Button variant="outline" size="sm" disabled={busy || !has(item.id)} onClick={() => onTest(item.id)}>用这个商品测试</Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 商品规格：买家拍的时候选的那几个，各自的价格和说明（比如谁的账号、管多久） */
export function SpecList({ specs, onChange }: { specs: XianyuItemSpec[]; onChange: (specs: XianyuItemSpec[]) => void }) {
  const set = (index: number, value: Partial<XianyuItemSpec>) => onChange(specs.map((spec, i) => (i === index ? { ...spec, ...value } : spec)));
  return (
    <div className="flex flex-col gap-[6px]">
      <div className="flex items-center gap-[8px]">
        <span className="text-[11.5px] text-fg-muted">规格（{specs.length} 个）· 价格和说明按规格分开写，bp 会先分清买家问的是哪个</span>
        <span className="flex-1" />
        <Button variant="outline" size="sm" disabled={specs.length >= 10} onClick={() => onChange([...specs, { name: "", price: "", note: "" }])}>+ 加规格</Button>
      </div>
      {specs.map((spec, index) => (
        <div key={index} className="flex items-center gap-[6px]">
          <Input className="h-[28px] w-[120px] text-[12px]" placeholder="规格名" value={spec.name} onChange={(e) => set(index, { name: e.target.value })} />
          <Input className="h-[28px] w-[72px] text-[12px]" placeholder="价格" value={spec.price} onChange={(e) => set(index, { price: e.target.value })} />
          <Input className="h-[28px] min-w-0 flex-1 text-[12px]" placeholder="说明：和别的规格差在哪" value={spec.note} onChange={(e) => set(index, { note: e.target.value })} />
          <IconButton icon="close" label="删掉这个规格" onClick={() => onChange(specs.filter((_, i) => i !== index))} />
        </div>
      ))}
    </div>
  );
}

/** 下拉选 bp 里配好的模型（`bp models`）；列表里没有当前值时也留着它 */
function BpModelSelect({ value, onChange }: { value: string; onChange: (model: string) => void }) {
  const [models, setModels] = useState<string[] | null>(null);
  useEffect(() => {
    void invoke<string[]>("xianyuIm:bpModels").then(setModels).catch(() => setModels([]));
  }, []);
  const options = models && !models.includes(value) ? [value, ...models] : models ?? [value];
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-[28px] w-[240px] text-[12px]"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map((model) => <SelectItem key={model} value={model}>{model}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

function RuleRow({ rule, onPatch, onRemove }: { rule: XianyuReplyRule; onPatch: (value: Partial<XianyuReplyRule>) => void; onRemove: () => void }) {
  const type = RULE_TYPES.find((item) => item.value === rule.matchType) ?? RULE_TYPES[0];
  return (
    <div className="flex flex-col gap-[8px] border-b border-line px-[14px] py-[12px] last:border-b-0">
      <div className="flex items-center gap-[8px]">
        <Select value={rule.matchType} onValueChange={(value) => onPatch({ matchType: value as XianyuReplyRule["matchType"] })}>
          <SelectTrigger className="h-[28px] w-[100px] shrink-0 text-[12px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {RULE_TYPES.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-fg-muted">{type.hint}</span>
        <Switch checked={rule.enabled} onCheckedChange={(checked) => onPatch({ enabled: checked })} />
        <IconButton icon="trash" label="删除规则" onClick={onRemove} />
      </div>
      <Textarea value={rule.content} onChange={(e) => onPatch({ content: e.target.value })} placeholder="回复内容" rows={2} className="min-h-[50px] text-[12.5px]" />
    </div>
  );
}
