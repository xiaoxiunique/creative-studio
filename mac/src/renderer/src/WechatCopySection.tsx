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
      <p className="text-muted-foreground text-xs">
        家人的视频号也想自动续登录时用：1. 点「做副本」，从微信官网下载最新版（约 500MB），复制成「WeChat2」（第二个是「WeChat3」）放进应用程序；
        2. 副本打开后让家人用手机扫码登录（她别的电脑上的微信会被挤下线）；
        3. 在家人账号的「…」菜单里点「授权用的微信」，选她的微信。之后续登录只找这个微信，不会用你的号。
      </p>
      <p className="text-muted-foreground text-xs">
        副本不会跟着微信自动升级，登录时提示「客户端版本太低」就点「用最新版重做」（会先关掉副本，聊天记录不丢）。
        最多两个副本：Mac 微信只在三个固定端口上开快捷登录要的服务，原来的加两个副本正好占满。
        复制后在本机重新签名，不改微信的程序和网络通信；不过多开微信不是官方功能，最好别用主力号做副本。
        第一次打开副本时，辅助功能、屏幕录制等权限要重新允许。
      </p>
    </section>
  );
}
