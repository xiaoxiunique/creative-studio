import { useState } from "react";
import type { Account } from "@shared/types";
import { FORK_TITLE_MAX, forkDraftFrom, type ForkDeliveryChoice, type ForkDraft, type ForkSku, type ForkSource } from "@shared/xianyu-fork";
import { riskSignals, type BrokerSettings } from "@shared/broker";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { invoke } from "./api";
import { IconButton } from "./components";

const DELIVERY: ForkDeliveryChoice[] = ["包邮", "按距离计费", "一口价", "无需邮寄"];
const LABEL = "text-[12px] text-fg-muted";
const yuan = (cent: number) => (cent / 100).toFixed(2).replace(/\.00$/, "");
const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** 闲鱼 fork：贴同款商品的链接 → 读出标题、描述、规格、图 → 改 → 确认后发到这个号。图片原样传（只去元数据、缩到 1600） */
export function XianyuFork({ account, open, onClose, onPublished }: {
  account: Account; open: boolean; onClose: () => void; onPublished: () => void;
}) {
  const [link, setLink] = useState("");
  const [source, setSource] = useState<ForkSource | null>(null);
  const [draft, setDraft] = useState<ForkDraft | null>(null);
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState<"read" | "publish" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<{ itemId: string; warnings: string[] } | null>(null);
  const [rewriting, setRewriting] = useState(false);

  const reset = () => {
    setLink(""); setSource(null); setDraft(null); setImages([]); setError(null); setDone(null);
  };
  const close = () => {
    if (busy === "publish") return;
    reset();
    onClose();
  };

  const read = async () => {
    setBusy("read");
    setError(null);
    try {
      const value = await invoke<ForkSource>("xianyuFork:read", account.id, link);
      const settings = await invoke<BrokerSettings>("xianyuBroker:settings", account.id);
      setSource(value);
      setImages(value.images.map((image) => image.url));
      // 价格默认按中介设置加价；每档都加
      setDraft(forkDraftFrom(value, settings.markup));
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(null);
    }
  };

  const rewrite = async () => {
    if (!source) return;
    setRewriting(true);
    setError(null);
    try {
      const value = await invoke<{ title: string; desc: string }>("xianyuFork:rewrite", account.id, source);
      patch(value);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setRewriting(false);
    }
  };

  const publish = async () => {
    if (!draft) return;
    setConfirm(false);
    setBusy("publish");
    setError(null);
    try {
      setDone(await invoke<{ itemId: string; warnings: string[] }>("xianyuFork:publish", account.id, {
        source: { itemId: source!.itemId, sellerId: source!.sellerId, seller: source!.seller }, draft, images,
      }));
      onPublished();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(null);
    }
  };

  const patch = (value: Partial<ForkDraft>) => setDraft((current) => current && { ...current, ...value });
  const patchSku = (index: number, value: Partial<ForkSku>) =>
    patch({ skus: draft!.skus.map((sku, i) => (i === index ? { ...sku, ...value } : sku)) });
  const titleLength = draft ? [...draft.title].length : 0;
  const invalid = !draft || titleLength === 0 || titleLength > FORK_TITLE_MAX || images.length === 0
    || (draft.delivery.choice === "一口价" && draft.delivery.postPrice === undefined)
    || draft.skus.some((sku) => sku.priceInCent <= 0);

  return (
    <Sheet open={open} onOpenChange={(value) => !value && close()}>
      <SheetContent className="w-[560px] gap-0 p-0 data-[side=right]:sm:max-w-[560px]">
        <SheetTitle className="border-b px-[22px] py-[16px] text-[16px] font-semibold">Fork 同款商品</SheetTitle>
        <div className="flex min-h-0 flex-1 flex-col gap-[14px] overflow-y-auto px-[22px] py-[16px]">
          {done ? (
            <div className="flex flex-col gap-[10px] text-[13px]">
              <div className="text-ok">已经发到「{account.nickname}」{done.itemId ? `，新商品 ID ${done.itemId}` : ""}。</div>
              {done.warnings.map((warning) => <div key={warning} className="text-warn">{warning}</div>)}
              <div className="flex gap-[8px]">
                {done.itemId && (
                  <Button size="sm" onClick={() => void invoke("account:openPage", account.id, `https://www.goofish.com/item?id=${done.itemId}`)}>打开商品页</Button>
                )}
                <Button variant="outline" size="sm" onClick={reset}>再 fork 一个</Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-[6px]">
                <span className={LABEL}>同款商品：闲鱼的分享文案、商品链接或商品 ID</span>
                <Textarea value={link} onChange={(e) => setLink(e.target.value)} className="min-h-[64px] text-[12.5px]"
                  placeholder="【闲鱼】https://m.tb.cn/… 「…」点击链接直接打开" />
                <Button size="sm" className="self-start" disabled={!link.trim() || busy !== null} onClick={() => void read()}>
                  {busy === "read" ? "正在读…" : source ? "重新读" : "读取商品"}
                </Button>
              </div>

              {source && draft && (
                <>
                  <div className="text-[12px] text-fg-muted">
                    来自「{source.seller || "卖家"}」· 商品 {source.itemId} · 原价 {source.price ?? "面议"}{source.skus.length ? ` · ${source.skus.length} 档规格` : ""}
                  </div>

                  {riskSignals(source).length > 0 && (
                    <div className="flex flex-col gap-[3px] rounded-[9px] bg-fill-warn px-[10px] py-[8px] text-[12px] text-warn">
                      <b>货源要留心（只是提醒）</b>
                      {riskSignals(source).map((signal) => <span key={signal}>{signal}</span>)}
                    </div>
                  )}

                  <div className="flex flex-col gap-[6px]">
                    <div className="flex items-center gap-[8px]">
                      <span className={cn(LABEL, "flex-1", titleLength > FORK_TITLE_MAX && "text-bad")}>标题（{titleLength}/{FORK_TITLE_MAX} 字）</span>
                      <Button variant="outline" size="sm" className="h-[24px] text-[11.5px]" disabled={rewriting || busy !== null} onClick={() => void rewrite()}>
                        {rewriting ? "bp 在改写…" : "用 bp 改写标题和描述"}
                      </Button>
                    </div>
                    <Input value={draft.title} onChange={(e) => patch({ title: e.target.value })} className="h-[30px] text-[13px]" />
                  </div>
                  <div className="flex flex-col gap-[6px]">
                    <span className={LABEL}>描述</span>
                    <Textarea value={draft.desc} onChange={(e) => patch({ desc: e.target.value })} className="min-h-[120px] text-[12.5px] leading-[1.6]" />
                  </div>

                  <div className="flex flex-col gap-[6px]">
                    <span className={LABEL}>图片（发 {images.length} / {source.images.length} 张，点图片去掉或加回；第一张是主图）</span>
                    <div className="flex flex-wrap gap-[8px]">
                      {source.images.map((image) => {
                        const on = images.includes(image.url);
                        return (
                          <button key={image.url} type="button" onClick={() => setImages(on ? images.filter((url) => url !== image.url) : source.images.map((i) => i.url).filter((url) => url === image.url || images.includes(url)))}
                            className={cn("relative size-[84px] overflow-hidden rounded-[8px] border-2", on ? "border-brand" : "border-transparent opacity-40")}>
                            <img src={image.url} alt="" className="size-full object-cover" />
                            {on && images[0] === image.url && <span className="absolute left-[4px] top-[4px] rounded-[4px] bg-brand px-[4px] text-[10px] text-white">主图</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {draft.skus.length > 0 ? (
                    <div className="flex flex-col gap-[6px]">
                      <span className={LABEL}>规格（{draft.skus.length} 档；名字、价格、库存可改，不要的删掉；括号里是比原价多的）</span>
                      {draft.skus.map((sku, index) => (
                        <div key={index} className="flex items-center gap-[6px]">
                          {sku.propertyList.map((p, pi) => (
                            <Input key={pi} className="h-[28px] min-w-0 flex-1 text-[12px]" title={`原来：${sku.sourceKey ?? ""}`} value={p.valueText}
                              onChange={(e) => patchSku(index, { propertyList: sku.propertyList.map((q, qi) => (qi === pi ? { ...q, valueText: e.target.value } : q)) })} />
                          ))}
                          <span className="w-[54px] shrink-0 text-right text-[11px] text-fg-muted">
                            (+{yuan(sku.priceInCent - (source.skus.find((s) => s.sourceKey === sku.sourceKey)?.priceInCent ?? sku.priceInCent))})
                          </span>
                          <span className="text-[12px] text-fg-muted">¥</span>
                          <Input className="h-[28px] w-[78px] text-[12px]" value={yuan(sku.priceInCent)}
                            onChange={(e) => patchSku(index, { priceInCent: Math.round((Number(e.target.value) || 0) * 100) })} />
                          <span className="text-[12px] text-fg-muted">库存</span>
                          <Input className="h-[28px] w-[64px] text-[12px]" value={sku.quantity}
                            onChange={(e) => patchSku(index, { quantity: Math.max(0, Number.parseInt(e.target.value, 10) || 0) })} />
                          <IconButton icon="close" label="删掉这档" onClick={() => patch({ skus: draft.skus.filter((_, i) => i !== index) })} />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex items-center gap-[8px]">
                      <span className={LABEL}>价格</span>
                      <Input className="h-[28px] w-[100px] text-[12px]" value={draft.price ?? ""} placeholder="空着是面议"
                        onChange={(e) => patch({ price: e.target.value.trim() === "" ? null : Number(e.target.value) || 0 })} />
                      <span className="text-[12px] text-fg-muted">元{source.price !== null && draft.price !== null ? `（原价 ${source.price}，多 ${(draft.price - source.price).toFixed(2)}）` : ""}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-[8px]">
                    <span className={LABEL}>运费</span>
                    <Select value={draft.delivery.choice} onValueChange={(choice) => patch({ delivery: { ...draft.delivery, choice: choice as ForkDeliveryChoice } })}>
                      <SelectTrigger className="h-[28px] w-[120px] text-[12px]"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectGroup>{DELIVERY.map((choice) => <SelectItem key={choice} value={choice}>{choice}</SelectItem>)}</SelectGroup></SelectContent>
                    </Select>
                    {draft.delivery.choice === "一口价" && (
                      <>
                        <Input className="h-[28px] w-[72px] text-[12px]" placeholder="邮费" value={draft.delivery.postPrice ?? ""}
                          onChange={(e) => patch({ delivery: { ...draft.delivery, postPrice: e.target.value.trim() === "" ? undefined : Number(e.target.value) || 0 } })} />
                        <span className="text-[12px] text-fg-muted">元</span>
                      </>
                    )}
                    <label className="ml-[8px] flex items-center gap-[6px] text-[12px]">
                      <Switch checked={Boolean(draft.delivery.selfPickup)} onCheckedChange={(selfPickup) => patch({ delivery: { ...draft.delivery, selfPickup } })} />
                      支持自提
                    </label>
                  </div>
                </>
              )}
              {error && <div className="break-all rounded-[9px] bg-fill-bad px-[10px] py-[8px] text-[12px] text-bad">{error}</div>}
            </>
          )}
        </div>
        {!done && source && (
          <div className="flex items-center gap-[10px] border-t px-[22px] py-[12px]">
            <span className="min-w-0 flex-1 text-[11.5px] text-fg-muted">图片原样传到你的号（只去掉元数据、缩到 1600 像素），发布前会再问一次</span>
            <Button variant="outline" size="sm" disabled={busy === "publish"} onClick={close}>取消</Button>
            <Button size="sm" disabled={invalid || busy !== null} onClick={() => setConfirm(true)}>{busy === "publish" ? "正在发布…" : `发到「${account.nickname}」`}</Button>
          </div>
        )}
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>发到「{account.nickname}」？</AlertDialogTitle>
              <AlertDialogDescription>
                会在你的闲鱼号上新发一个商品「{draft?.title}」：{images.length} 张图{draft?.skus.length ? `，${draft.skus.length} 档规格` : `，${draft?.price ?? "面议"} 元`}，{draft?.delivery.choice}。发出去就是公开在售。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>再看看</AlertDialogCancel>
              <AlertDialogAction onClick={() => void publish()}>发布</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
