/**
 * 设置页「微信副本」：一键复制出第二、第三个微信（官网最新版，改身份本机重签），和原来的微信同时开着登家人的号。
 * 家人的账号在账号菜单「授权用的微信」里选这个微信，续登录就只找它。
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { invoke } from "./api";

export interface WechatCopyStatus {
  copies: Array<{ n: number; installed: boolean; version: string | null; running: boolean }>;
  building: { n: number; text: string } | null;
  error: string | null;
  wechats: Array<{ port: number; wechat: string }>;
}

const FORM = "bg-card border border-border rounded-xl p-[14px] mb-[14px] flex flex-col gap-[10px] max-w-[760px]";
const ROW = "flex justify-between items-center gap-[12px]";

export function WechatCopySection() {
  const [status, setStatus] = useState<WechatCopyStatus | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const refresh = () => void invoke<WechatCopyStatus>("wechatCopy:status").then(setStatus);
  useEffect(refresh, []);
  // 做副本时每 2 秒看一次进度
  useEffect(() => {
    if (!status?.building) return;
    const timer = setTimeout(refresh, 2000);
    return () => clearTimeout(timer);
  }, [status]);

  const build = async (n: number) => {
    setNote(null);
    await invoke("wechatCopy:build", n);
    refresh();
  };
  const open = async (n: number) => {
    setNote(null);
    try {
      await invoke("wechatCopy:open", n);
      setNote("已打开，登录窗口出来后让家人用手机扫码");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const busy = !status || Boolean(status.building);
  // 已经做了的副本都列出来；还能做的只露一个「再做一个」
  const made = status?.copies.filter((c) => c.installed) ?? [];
  const next = status?.copies.find((c) => !c.installed);
  return (
    <section className={FORM}>
      <h3>微信副本（同时登第二、第三个微信）</h3>
      {made.map((c) => (
        <label key={c.n} className={ROW}>副本 WeChat{c.n}
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{status?.building?.n === c.n ? status.building.text : `${c.version ?? "版本未知"} · ${c.running ? "开着" : "没开"}`}</span>
            <Button variant="outline" disabled={busy} onClick={() => void build(c.n)}>用最新版重做</Button>
            <Button variant="outline" disabled={busy} onClick={() => void open(c.n)}>打开</Button>
          </span>
        </label>
      ))}
      {next && (
        <label className={ROW}>{made.length ? "再加一个微信" : "副本"}
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{status?.building?.n === next.n ? status.building.text : made.length ? "" : "还没有"}</span>
            <Button variant="outline" disabled={busy} onClick={() => void build(next.n)}>{made.length ? `做副本 WeChat${next.n}` : "做副本"}</Button>
          </span>
        </label>
      )}
      {status?.error && <p className="text-xs text-destructive">上次没做成：{status.error}</p>}
      <label className={ROW}>电脑上开着的微信
        <span className="flex items-center gap-1.5">
          <span>{status ? (status.wechats.length ? status.wechats.map((w) => w.wechat).join("、") : "没有") : ""}</span>
          <Button variant="ghost" onClick={refresh}>刷新</Button>
        </span>
      </label>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      <p className="text-muted-foreground text-xs">副本登录后，在账号的「授权用的微信」里选择它。</p>
      <details className="text-muted-foreground text-xs leading-relaxed">
        <summary>了解更多</summary>
        从微信官网下载并在本机制作副本，最多两个。扫码登录可能让另一台电脑上的微信下线。
        副本不会自动升级，重做会先关闭副本。首次打开需重新授权。多开不是微信官方功能。
      </details>
    </section>
  );
}
