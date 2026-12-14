/**
 * 设置页「连接手机」：显示 shizhen://pair 二维码、Tailscale 地址、复制链接与重新生成 token。
 */
import QRCode from "qrcode";
import { Check, Copy, RefreshCw, Smartphone } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { PhonePairingInfo, RegenerateTokenResult } from "@shared/types";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { invoke } from "./api";

const FORM = "bg-card border border-border rounded-xl p-[14px] mb-[14px] flex flex-col gap-[12px] max-w-[760px]";

export function PhonePairingSection() {
  const [info, setInfo] = useState<PhonePairingInfo | null>(null);
  const [qr, setQr] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await invoke<PhonePairingInfo>("pairing:get");
      setInfo(next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const pairUrl = info?.pairUrl ?? null;
  useEffect(() => {
    if (!pairUrl) {
      setQr("");
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(pairUrl, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 440,
      color: { dark: "#111111", light: "#ffffff" },
    }).then((url) => {
      if (!cancelled) setQr(url);
    }).catch((e) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    });
    return () => { cancelled = true; };
  }, [pairUrl]);

  const copyLink = async () => {
    if (!pairUrl) return;
    await invoke("shell:copy", pairUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const regenerate = async () => {
    setConfirmRegen(false);
    setRegenerating(true);
    setNote(null);
    try {
      const reply = await invoke<RegenerateTokenResult>("pairing:regenerateToken");
      setInfo(reply.info);
      setNote(reply.externalRunning
        ? { ok: true, text: "已生成新 token；当前 8821 服务由外部进程启动，重启该服务后生效，旧手机需重新扫码。" }
        : { ok: true, text: "已重新生成 token，旧手机需重新扫码连接。" });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <section className={FORM} data-testid="phone-pairing-section">
      <div className="flex items-center justify-between gap-[12px]">
        <div className="flex items-center gap-[8px]">
          <Smartphone className="size-4 text-muted-foreground" />
          <h3>连接手机</h3>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void load()}>
          <RefreshCw className="size-3.5" />
          刷新
        </Button>
      </div>

      {error && <p className="text-xs text-destructive">{error}</p>}

      {!info && !error && (
        <p className="text-muted-foreground text-xs">正在检测 Tailscale 地址…</p>
      )}

      {info && !info.tailscaleIp && (
        <div className="rounded-lg border border-edge-warn bg-fill-warning px-[12px] py-[10px] flex flex-col gap-[6px]">
          <div className="font-medium text-foreground">未检测到本机 Tailscale 地址</div>
          <p className="text-muted-foreground text-xs m-0">
            手机通过 Tailscale 连接这台 Mac（端口 {info.port}）。请先在 Mac 上打开 Tailscale 并登录，连上后这里会自动显示配对二维码。
          </p>
          <div className="flex gap-1.5 pt-[2px]">
            <Button variant="outline" size="sm" onClick={() => void load()}>重新检测</Button>
          </div>
        </div>
      )}

      {info && info.tailscaleIp && (
        <div className="flex items-start gap-[18px] flex-wrap sm:flex-nowrap">
          <div
            className="bg-white p-[12px] rounded-xl border border-black/10 shadow-xs shrink-0"
            aria-label="连接手机二维码"
          >
            {qr ? (
              <img
                src={qr}
                alt="连接手机二维码"
                className="block size-[200px] select-none"
                style={{ imageRendering: "pixelated" }}
              />
            ) : (
              <div className="size-[200px] grid place-items-center text-xs text-neutral-500">
                生成中…
              </div>
            )}
          </div>

          <div className="flex-1 min-w-[240px] flex flex-col gap-[10px] py-[2px]">
            <div className="flex items-center gap-[8px] flex-wrap">
              <span className="inline-flex items-center gap-[6px] px-[8px] py-[2px] rounded-full text-xs border border-edge-ok bg-fill-success text-success">
                <span className="inline-block size-[6px] rounded-full bg-success" />
                Tailscale 已连接
              </span>
              {!info.backendRunning && (
                <span className="inline-flex items-center gap-[6px] px-[8px] py-[2px] rounded-full text-xs border border-edge-warn bg-fill-warning text-warning">
                  拾帧服务未在 {info.port} 端口监听
                </span>
              )}
            </div>

            <p className="text-muted-foreground text-xs m-0">
              用 iPhone 上的拾帧扫码，或直接用系统相机扫一扫即可连上这台 Mac。手机和 Mac 需要登录同一个 Tailscale 网络。
            </p>

            <div className="flex flex-col gap-[4px]">
              <span className="text-muted-foreground text-xs">服务地址</span>
              <div className="font-mono text-sm select-text bg-muted border border-border rounded-lg px-[10px] py-[6px] text-foreground break-all">
                {info.serverUrl}
              </div>
            </div>

            <div className="flex items-center gap-[8px] flex-wrap pt-[2px]">
              <Button variant="outline" disabled={!pairUrl} onClick={() => void copyLink()}>
                {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                {copied ? "已复制链接" : "复制链接"}
              </Button>
              <Button variant="outline" disabled={regenerating} onClick={() => setConfirmRegen(true)}>
                <RefreshCw className={"size-3.5" + (regenerating ? " animate-spin" : "")} />
                {regenerating ? "重新生成中…" : "重新生成 token"}
              </Button>
            </div>

            {note ? (
              <p className={"text-xs m-0 " + (note.ok ? "text-success" : "text-destructive")}>{note.text}</p>
            ) : (
              <p className="text-muted-foreground text-xs m-0">
                重新生成 token 后，之前已连接的手机会失效，需要重新扫码。
              </p>
            )}
          </div>
        </div>
      )}

      <AlertDialog open={confirmRegen} onOpenChange={setConfirmRegen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>重新生成 token？</AlertDialogTitle>
            <AlertDialogDescription>
              生成新的连接令牌后，旧令牌会立即失效，之前已配对的手机需要重新扫描新的二维码才能继续连接。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void regenerate()}>重新生成</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
