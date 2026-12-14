import { useEffect, useState } from "react";
import type { Account, XianyuItem, XianyuItemProfile, XianyuReplyConfig } from "@shared/types";
import { DEFAULT_ITEM_PROFILE, hasItemProfile } from "@shared/xianyu-reply";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { invoke } from "./api";
import { IconButton } from "./components";
import { XianyuFork } from "./XianyuFork";
import { SpecList } from "./XianyuIm";

type Tab = XianyuItem["status"];

const TABS: { value: Tab; label: string }[] = [
  { value: "onSale", label: "在售" },
  { value: "sold", label: "已卖出" },
  { value: "offShelf", label: "已下架" },
];

const STATUS: Record<Tab, { label: string; color: string }> = {
  onSale: { label: "在售", color: "#16a34a" },
  sold: { label: "已卖出", color: "#71717a" },
  offShelf: { label: "已下架", color: "#ea580c" },
};

const itemUrl = (item: XianyuItem) => `https://www.goofish.com/item?id=${encodeURIComponent(item.id)}`;
const price = (value: string | null) => (value ? `¥${value}` : "—");

/** 闲鱼商品管理：全部状态下架 / 已卖出 / 在售；重新上架没有接口，只能去官方网页。 */
export function XianyuItems({ account }: { account: Account }) {
  const [items, setItems] = useState<XianyuItem[] | null>(null);
  const [config, setConfig] = useState<XianyuReplyConfig | null>(null);
  const [tab, setTab] = useState<Tab>("onSale");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<XianyuItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<Record<string, boolean>>({});
  const [blockedId, setBlockedId] = useState<string | null>(null);
  const [forking, setForking] = useState(false);
  const [editing, setEditing] = useState<{ id: string; draft: XianyuItemProfile } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async (refresh = false) => {
    setLoading(true);
    setBlocked({});
    setBlockedId(null);
    try {
      const list = await invoke<XianyuItem[]>("xianyuIm:manageItems", account.id, refresh);
      setItems(list);
      setError(null);
      try {
        setConfig(await invoke<XianyuReplyConfig>("xianyuIm:config", account.id));
      } catch {
        // 资料状态读不到不影响商品列表
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setItems(null);
    setConfig(null);
    setError(null);
    setTab("onSale");
    setBlocked({});
    setBlockedId(null);
    setEditing(null);
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id]);

  const openItem = (item: XianyuItem) => void invoke("account:openPage", account.id, itemUrl(item));

  const delist = async () => {
    const item = pending;
    if (!item) return;
    setBusy(true);
    try {
      await invoke("xianyuIm:delist", account.id, item);
      setItems((current) => current?.map((row) => (row.id === item.id ? { ...row, status: "offShelf" } : row)) ?? current);
      setPending(null);
      setTab("offShelf");
      void load(true);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (/无忧卖|DOWN_SHELF_FAIL|FAIL_BIZ_BAD_REQUEST/.test(message)) {
        setBlocked((current) => ({ ...current, [item.id]: true }));
        setBlockedId(item.id);
        setError("这件商品在「无忧卖-售卖中」，闲鱼接口不能直接下架。请到闲鱼 App 的「无忧卖 → 售卖中」把库存改成 0 或结束推广，再回来刷新重试。");
      } else {
        setError(message);
      }
      setPending(null);
    } finally {
      setBusy(false);
    }
  };

  const toggleProfile = (item: XianyuItem) => {
    if (editing?.id === item.id) return setEditing(null);
    const current = config?.bp.items[item.id];
    setEditing({ id: item.id, draft: { title: item.title, profile: current?.profile ?? "", specs: current?.specs ?? [] } });
  };

  // 存之前重读一遍设置，只改这一个商品的资料，别覆盖客服页存过的别的东西
  const saveProfile = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      const latest = await invoke<XianyuReplyConfig>("xianyuIm:config", account.id);
      const next = { ...latest, bp: { ...latest.bp, items: { ...latest.bp.items, [editing.id]: editing.draft } } };
      setConfig(await invoke<XianyuReplyConfig>("xianyuIm:saveConfig", account.id, next));
      setEditing(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const blockedItem = blockedId ? items?.find((item) => item.id === blockedId) ?? null : null;

  const counts = (status: Tab) => items?.filter((item) => item.status === status).length ?? 0;
  const rows = items?.filter((item) => item.status === tab) ?? [];

  return (
    <div className="flex min-w-0 flex-col gap-[14px]">
      <XianyuFork account={account} open={forking} onClose={() => setForking(false)} onPublished={() => { setTab("onSale"); void load(true); }} />
      <div className="sticky top-0 z-[1] flex items-center gap-[10px] bg-bg py-[4px]">
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
          <TabsList variant="line">
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
                <span className="ml-[4px] text-[11px] text-fg-muted">{counts(item.value)}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <span className="flex-1" />
        <Button size="sm" onClick={() => setForking(true)}>Fork 同款</Button>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void load(true)}>
          {loading ? "刷新中…" : "刷新"}
        </Button>
      </div>

      {error && (
        <div className="flex items-start gap-[10px] rounded-[9px] bg-fill-warn px-[10px] py-[8px] text-[11.5px] leading-[1.5] text-warn">
          <span className="min-w-0 flex-1">{error}</span>
          {blockedItem && (
            <Button variant="outline" size="sm" className="shrink-0" onClick={() => openItem(blockedItem)}>打开商品页</Button>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-[12px] border border-line bg-panel">
        <div className="grid grid-cols-[44px_minmax(0,1fr)_84px_70px_96px] items-center gap-[12px] border-b border-line px-[14px] py-[7px] text-[11px] text-fg-muted">
          <span />
          <span>商品</span>
          <span>价格</span>
          <span>状态</span>
          <span className="text-right">操作</span>
        </div>

        {items === null || (loading && items.length === 0) ? (
          <div className="px-[14px] py-[32px] text-center text-[12px] text-fg-muted">正在读商品…</div>
        ) : rows.length === 0 ? (
          <div className="px-[14px] py-[32px] text-center text-[12px] text-fg-muted">
            {tab === "onSale" ? "没有在售商品" : tab === "sold" ? "没有已卖出商品" : "没有已下架商品"}
          </div>
        ) : rows.map((item) => {
          const status = STATUS[item.status];
          const profile = config && item.status === "onSale" ? hasItemProfile(config.bp, item.id) : null;
          const isBlocked = Boolean(blocked[item.id]);
          return (
            <div key={item.id} className="border-b border-line last:border-b-0">
            <div className="grid grid-cols-[44px_minmax(0,1fr)_84px_70px_96px] items-center gap-[12px] px-[14px] py-[9px]">
              {item.coverUrl
                ? <img src={item.coverUrl} alt="" className="size-[40px] rounded-[7px] object-cover" />
                : <div className="size-[40px] rounded-[7px] bg-soft" />}
              <div className="min-w-0">
                <div className="truncate text-[12.5px]">{item.title || `商品 ${item.id}`}</div>
                <div className="mt-[1px] flex items-center gap-[6px] text-[10.5px] text-fg-muted">
                  <span className="truncate font-mono">{item.id}</span>
                  {item.status === "onSale" && profile !== null && (
                    <button className={profile ? "text-ok hover:underline" : "text-brand hover:underline"} onClick={() => toggleProfile(item)}>
                      {editing?.id === item.id ? "收起资料" : profile ? "资料已写 · 改" : "资料未写 · 去写"}
                    </button>
                  )}
                  {isBlocked && <span className="text-warn">无忧卖-售卖中</span>}
                </div>
              </div>
              <div className="text-[12px] tabular-nums">{price(item.price)}</div>
              <div className="inline-flex items-center gap-[5px] text-[11.5px]" style={{ color: status.color }}>
                <span className="inline-block size-[6px] rounded-full" style={{ background: status.color }} />
                {status.label}
              </div>
              <div className="flex items-center justify-end gap-[2px]">
                {item.status === "onSale" ? (
                  isBlocked ? (
                    <Button variant="outline" size="sm" onClick={() => openItem(item)}>去商品页处理</Button>
                  ) : (
                    <>
                      <IconButton icon="external" label="打开商品页" onClick={() => openItem(item)} />
                      <Button variant="ghost" size="sm" className="text-bad" onClick={() => setPending(item)}>下架</Button>
                    </>
                  )
                ) : item.status === "offShelf" ? (
                  <Button variant="outline" size="sm" onClick={() => openItem(item)}>去网页上架</Button>
                ) : (
                  <Button variant="ghost" size="sm" onClick={() => openItem(item)}>商品页</Button>
                )}
              </div>
            </div>
            {editing?.id === item.id && (
              <div className="flex flex-col gap-[8px] px-[14px] pb-[12px] pl-[70px]">
                <Textarea value={editing.draft.profile} placeholder={DEFAULT_ITEM_PROFILE} className="min-h-[120px] text-[12.5px] leading-[1.6]"
                  onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, profile: e.target.value } })} />
                <SpecList specs={editing.draft.specs} onChange={(specs) => setEditing({ ...editing, draft: { ...editing.draft, specs } })} />
                <div className="flex items-center justify-end gap-[8px]">
                  <span className="flex-1 text-[11px] text-fg-muted">和「客服」页的商品资料是同一份，在哪边改都行</span>
                  <Button variant="ghost" size="sm" disabled={saving} onClick={() => setEditing(null)}>取消</Button>
                  <Button size="sm" disabled={saving} onClick={() => void saveProfile()}>{saving ? "保存中…" : "保存资料"}</Button>
                </div>
              </div>
            )}
            </div>
          );
        })}
      </div>

      <div className="text-[11px] leading-[1.5] text-fg-muted">
        下架走闲鱼接口，点完会在这里变成「已下架」；重新上架没有接口，会打开官方商品页，在网页里操作。
      </div>

      <AlertDialog open={Boolean(pending)} onOpenChange={(open) => { if (!open && !busy) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>下架「{pending?.title || pending?.id}」？</AlertDialogTitle>
            <AlertDialogDescription>下架后买家不能再购买；重新上架要去官方网页操作。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void delist()}>下架</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
