import { useEffect, useState } from "react";
import { formatDateTime } from "@shared/health";
import type { AppState } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { invoke } from "./api";

const FORM = "bg-card border border-border rounded-xl p-[14px] mb-[14px] flex flex-col gap-[10px] max-w-[760px]";
const ROW = "flex justify-between items-center gap-[12px]";

/** 设置页「另一台电脑」和「更新」：两台电脑经 Tailscale 同步视频号登录、发 App 更新 */
export function LinkSection({ state }: { state: AppState }) {
  const { settings, update } = state;
  const [target, setTarget] = useState(settings.linkTarget);
  const [targetToken, setTargetToken] = useState(settings.linkTargetToken);
  useEffect(() => setTarget(settings.linkTarget), [settings.linkTarget]);
  useEffect(() => setTargetToken(settings.linkTargetToken), [settings.linkTargetToken]);
  const targetUrl = target.trim().replace(/\/$/, "");
  const targetValid = targetUrl === "" || /^https?:\/\/[^\s/]+$/.test(targetUrl);
  const targetDirty = targetUrl !== settings.linkTarget || targetToken.trim() !== settings.linkTargetToken;

  const setListen = async (on: boolean) => {
    const token = settings.linkToken || await invoke<string>("link:newToken");
    await invoke("link:apply", { ...settings, linkListen: on, linkToken: token });
  };
  const newToken = async () => invoke("link:apply", { ...settings, linkToken: await invoke<string>("link:newToken") });
  const applyTarget = () => targetValid && invoke("link:apply", { ...settings, linkTarget: targetUrl, linkTargetToken: targetToken.trim() });

  return (
    <>
      <section className={FORM}>
        <h3>另一台电脑</h3>
        <p className="text-muted-foreground text-xs">
          两台电脑经 Tailscale 同步视频号的登录：家人的视频号放在登着她微信的那台电脑上自动续登录，续完把登录推到发视频的这台。
        </p>
        <label className={ROW}>接收另一台电脑同步来的登录
          <Switch checked={settings.linkListen} onCheckedChange={(on) => void setListen(on)} />
        </label>
        {settings.linkListen && (
          <>
            <label className={ROW}>本机地址<span className="font-mono text-xs select-text">{state.linkAddress ?? "没连上 Tailscale"}</span></label>
            <label className={ROW}>令牌
              <span className="flex items-center gap-1.5"><span className="font-mono text-xs select-text max-w-[360px] truncate">{settings.linkToken}</span>
                <Button variant="outline" onClick={() => void navigator.clipboard.writeText(settings.linkToken)}>复制</Button>
                <Button variant="outline" onClick={() => void newToken()}>换一个</Button></span>
            </label>
            <p className="text-muted-foreground text-xs">在另一台电脑的拾帧里，把这里的地址和令牌填进「推送到」。只监听 Tailscale 地址，没令牌连不上。</p>
          </>
        )}
        <label className={ROW}>推送到（另一台电脑的地址）
          <span><Input className="w-70" value={target} placeholder="http://100.x.x.x:8812，不推就留空" onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void applyTarget()} /></span>
        </label>
        <label className={ROW}>它的令牌
          <span><Input className="w-70" type="password" value={targetToken} onChange={(e) => setTargetToken(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void applyTarget()} /></span>
        </label>
        <div className={ROW}>
          <span className={"text-xs " + (targetValid ? "text-muted-foreground" : "text-destructive")}>
            {targetValid ? "本机视频号登录或续登录成功后，马上把登录推过去；也从它取 App 更新" : "地址要像 http://100.92.130.20:8812"}
          </span>
          <Button variant="outline" disabled={!targetValid || !targetDirty} onClick={() => void applyTarget()}>应用</Button>
        </div>
      </section>
      <section className={FORM}>
        <h3>更新</h3>
        <label className={ROW}>当前版本<span className="font-mono text-xs">{update.version}</span></label>
        <label className={ROW}>更新从哪取<span className="font-mono text-xs select-text">{update.feed ?? "没设：开接收端或填「推送到」后自动更新"}</span></label>
        <label className={ROW}>上次检查
          <span className="flex items-center gap-1.5">
            <span className={"text-xs " + (update.error ? "text-destructive" : "text-muted-foreground")}>
              {update.downloaded ? `${update.downloaded} 已下好，闲下来就重启装上`
                : update.available ? `正在下载 ${update.available}`
                : update.error ? update.error.slice(0, 80)
                : update.lastCheck ? `${formatDateTime(update.lastCheck)} · 已是最新` : "还没有"}
            </span>
            <Button variant="outline" disabled={!update.feed} onClick={() => void invoke("update:check")}>检查更新</Button>
          </span>
        </label>
      </section>
    </>
  );
}
