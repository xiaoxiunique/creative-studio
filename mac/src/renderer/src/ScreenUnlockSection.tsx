/**
 * 设置页「锁屏自动解锁」：存 Mac 登录密码（主进程用钥匙串加密，界面拿不回来）、看辅助功能权限、锁屏试一下。
 * 存了密码之后，视频号续登录碰上锁屏会先自动解开，续完马上锁回去；「合盖不休眠」也用这个密码。
 */
import { useEffect, useState } from "react";
import type { Settings } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { invoke } from "./api";

interface Status { saved: boolean; trusted: boolean }

const FORM = "bg-card border border-border rounded-xl p-[14px] mb-[14px] flex flex-col gap-[10px] max-w-[760px]";
const ROW = "flex justify-between items-center gap-[12px]";

export function ScreenUnlockSection({ settings }: { settings: Settings }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [password, setPassword] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const refresh = () => void invoke<Status>("screenUnlock:status").then(setStatus);
  useEffect(refresh, []);

  const save = async (value: string | null) => {
    setNote(null);
    try {
      setStatus(await invoke<Status>("screenUnlock:save", value));
      setPassword("");
      setNote({ ok: true, text: value ? "已保存" : "已清除，锁屏时不再自动解锁" });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const test = async () => {
    setTesting(true);
    setNote(null);
    const reply = await invoke<{ ok: boolean; error?: string }>("screenUnlock:test");
    setTesting(false);
    setNote(reply.ok ? { ok: true, text: "锁屏后自动解开了" } : { ok: false, text: reply.error ?? "没解开" });
  };

  return (
    <section className={FORM}>
      <h3>锁屏自动解锁</h3>
      <label className={ROW}>Mac 登录密码
        <span className="flex gap-1.5">
          <Input className="w-56" type="password" value={password} placeholder={status?.saved ? "已保存（重新填写可替换）" : "没保存"}
            onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && password && void save(password)} />
          <Button variant="outline" disabled={!password} onClick={() => void save(password)}>保存</Button>
          {status?.saved && <Button variant="outline" onClick={() => void save(null)}>清除</Button>}
        </span>
      </label>
      <label className={ROW}>辅助功能权限
        <span className="flex items-center gap-1.5">
          <span className={status?.trusted ? "text-success" : "text-destructive"}>{status ? (status.trusted ? "已开启" : "没开启") : ""}</span>
          {status && !status.trusted && <Button variant="outline" onClick={() => void invoke("screenUnlock:requestAccess").then(refresh)}>去开启</Button>}
          <Button variant="ghost" onClick={refresh}>刷新</Button>
        </span>
      </label>
      <label className={ROW}>合盖不休眠（插着电时）
        <Switch checked={settings.lidAwake} disabled={!status?.saved && !settings.lidAwake}
          onCheckedChange={(on) => void invoke("settings:update", { ...settings, lidAwake: on })} />
      </label>
      <div className={ROW}>
        <span className={"text-xs " + (note ? (note.ok ? "text-success" : "text-destructive") : "text-muted-foreground")}>{testing ? "正在锁屏，几秒后自动解开…" : note?.text ?? ""}</span>
        <Button variant="outline" disabled={!status?.saved || !status.trusted || testing} onClick={() => void test()}>锁屏试一下</Button>
      </div>
      <p className="text-muted-foreground text-xs">保存密码后，视频号续登录时可自动解锁，用完立即锁回。</p>
      <details className="text-muted-foreground text-xs leading-relaxed">
        <summary>了解更多</summary>
        密码用钥匙串加密保存在本机，通过辅助功能输入，不适用于开机登录或磁盘解锁。
        合盖不休眠会用保存的密码更改系统设置，拔掉电源后恢复正常休眠。
      </details>
    </section>
  );
}
