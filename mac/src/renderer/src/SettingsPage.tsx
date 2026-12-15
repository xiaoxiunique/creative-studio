import { LibrarySettings } from "./workbench/LibrarySetup";
import { Bot, FolderOpen, Gauge, Settings, ShieldCheck, Smartphone } from 'lucide-react';
import { McpPage } from './McpPage';
import { useEffect, useState } from "react";
import { formatDateTime } from "@shared/health";
import { INTERVAL_CHOICES, type AppState } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { invoke } from "./api";
import { ScreenUnlockSection } from "./ScreenUnlockSection";
import { WechatCopySection } from "./WechatCopySection";
import { PhonePairingSection } from "./PhonePairingSection";
import { parseAmuxUrl } from "./workbench/amuxSettings";

interface AmuxReply { ok: boolean; status: number; error?: string }

const FORM = "bg-card border border-border rounded-xl p-[14px] mb-[14px] flex flex-col gap-[10px] max-w-[760px]";
const ROW = "flex justify-between items-center gap-[12px]";

const groups = [
  ['general', '通用', Settings], ['library', '作品库', FolderOpen], ['phone', '连接手机', Smartphone], ['checks', '账号检测', ShieldCheck],
  ['ai', '给 AI 用', Bot], ['advanced', '高级', Gauge],
] as const;
export type SettingsGroup = typeof groups[number][0];

export function SettingsPage({ state, group, onSelect, onConfigured }: {
  onConfigured: (mode: "creation" | "accounts") => void;
  state: AppState; group: SettingsGroup; onSelect: (group: SettingsGroup) => void;
}) {
  const { settings } = state;
  const [port, setPort] = useState(String(state.mcp.config.port));
  const [cdpPort, setCdpPort] = useState(String(settings.cdpPort));
  const [amuxUrl, setAmuxUrl] = useState(settings.amuxUrl);
  const [amuxToken, setAmuxToken] = useState(settings.amuxToken);
  /** 「测试连接」的结果：null 没测，testing 测着 */
  const [amuxTest, setAmuxTest] = useState<{ ok: boolean; text: string } | "testing" | null>(null);
  useEffect(() => setPort(String(state.mcp.config.port)), [state.mcp.config.port]);
  useEffect(() => setAmuxUrl(settings.amuxUrl), [settings.amuxUrl]);
  useEffect(() => setAmuxToken(settings.amuxToken), [settings.amuxToken]);
  const parsedAmuxUrl = parseAmuxUrl(amuxUrl);
  const amuxDirty = parsedAmuxUrl !== settings.amuxUrl || amuxToken.trim() !== settings.amuxToken;
  /** 保存后创作、运营立刻按新地址连 */
  const applyAmux = async () => {
    if (!parsedAmuxUrl) return;
    if (amuxDirty) await invoke("settings:update", { ...settings, amuxUrl: parsedAmuxUrl, amuxToken: amuxToken.trim() });
    setAmuxUrl(parsedAmuxUrl);
  };
  /** 只测填着的地址和令牌，不保存、不让创作、运营换地址；保存只有「应用」 */
  const testAmux = async () => {
    if (!parsedAmuxUrl) return;
    setAmuxTest("testing");
    const reply = await invoke<AmuxReply>("amux:test", parsedAmuxUrl, amuxToken.trim());
    setAmuxTest(reply.ok ? { ok: true, text: "连上了" }
      : reply.status === 401 || reply.status === 403 ? { ok: false, text: "令牌不对" }
      : { ok: false, text: "连不上拍板服务" });
  };
  const applyPort = () => {
    const value = Number(port);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) return setPort(String(state.mcp.config.port));
    void invoke("mcp:apply", { ...state.mcp.config, port: value });
  };
  const applyCdp = () => {
    const value = Number(cdpPort);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) return setCdpPort(String(settings.cdpPort));
    void invoke("settings:update", { ...settings, cdpPort: value });
  };
  return (
    <div className="flex min-w-0 min-h-0 flex-1">
      <nav className="w-[clamp(200px,17vw,232px)] bg-side border-r p-3 [-webkit-app-region:drag]">
        <h3 className="text-base m-2 mb-4">设置</h3>
        {groups.map(([id, label, Icon]) => (
          <button key={id} aria-pressed={group === id} onClick={() => onSelect(id)}
            className="flex w-full items-center gap-3 rounded-lg px-3 h-9 hover:bg-fill aria-pressed:bg-select [-webkit-app-region:no-drag]">
            <Icon size={16} />{label}
          </button>
        ))}
      </nav>
      <main key={group} className="min-w-0 flex-1 overflow-auto pb-6 bg-background">
        <div className="h-6 [-webkit-app-region:drag]" />
        {group === 'ai' ? <McpPage state={state} /> : (
          <div className="px-6">
            <h1 className="mb-5">{groups.find(([id]) => id === group)?.[1]}</h1>
            {group === 'general' && <>
              <ScreenUnlockSection settings={settings} />
              <WechatCopySection />
            </>}
            {group === 'library' && <LibrarySettings onDone={onConfigured} />}
            {group === 'phone' && <PhonePairingSection />}
            {group === 'checks' && (
              <section className={FORM}>
                <h3>登录状态</h3>
                <label className={ROW}>自动检测间隔
                  <Select value={String(settings.checkIntervalHours)} onValueChange={(v) => invoke("settings:update", { ...settings, checkIntervalHours: Number(v) })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {INTERVAL_CHOICES.map((h) => <SelectItem key={h} value={String(h)}>{h === 24 ? "每天" : `${h} 小时`}</SelectItem>)}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </label>
                <label className={ROW}>账号出问题时发通知
                  <Switch checked={settings.notifyOnProblem} onCheckedChange={(checked) => invoke("settings:update", { ...settings, notifyOnProblem: checked })} />
                </label>
                <label className={ROW}>上次自动检测<span>{state.lastAutoCheckAt ? formatDateTime(state.lastAutoCheckAt) : "还没有"}</span></label>
              </section>
            )}
            {group === 'advanced' && <>
              <section className={FORM}>
                <h3>MCP</h3>
                <label className={ROW}>端口
                  <span className="flex gap-1.5"><Input className="w-20" value={port} onChange={(e) => setPort(e.target.value)} onKeyDown={(e) => e.key === "Enter" && applyPort()} />
                    <Button variant="outline" disabled={Number(port) === state.mcp.config.port} onClick={applyPort}>应用</Button></span>
                </label>
                <p className="text-muted-foreground text-xs">只监听本机 127.0.0.1，默认端口 8811。</p>
              </section>
              <section className={FORM}>
                <h3>内嵌浏览器</h3>
                <label className={ROW}>调试端口（CDP）
                  <span className="flex gap-1.5"><Input className="w-20" value={cdpPort} onChange={(e) => setCdpPort(e.target.value)} onKeyDown={(e) => e.key === "Enter" && applyCdp()} />
                    <Button variant="outline" disabled={Number(cdpPort) === settings.cdpPort} onClick={applyCdp}>应用</Button></span>
                </label>
                <p className="text-muted-foreground text-xs">仅本机可连，无需密码，本机程序可以用已登录的账号操作页面。重启拍板后生效。</p>
              </section>
              <section className={FORM}>
                <h3>拍板服务</h3>
                <label className={ROW}>地址
                  <span><Input className="w-70" value={amuxUrl} placeholder="http://127.0.0.1:8821" onChange={(e) => { setAmuxUrl(e.target.value); setAmuxTest(null); }} onKeyDown={(e) => e.key === "Enter" && void applyAmux()} /></span>
                </label>
                <label className={ROW}>令牌
                  <span><Input className="w-70" type="password" value={amuxToken} placeholder="没开令牌就留空" onChange={(e) => { setAmuxToken(e.target.value); setAmuxTest(null); }} onKeyDown={(e) => e.key === "Enter" && void applyAmux()} /></span>
                </label>
                <div className={ROW}><span className={"text-xs " + (amuxTest === null || amuxTest === "testing" ? "text-muted-foreground" : amuxTest.ok ? "text-success" : "text-destructive")}>
                    {!parsedAmuxUrl ? "地址要以 http:// 或 https:// 开头" : amuxTest === "testing" ? "正在连…" : amuxTest?.text ?? ""}
                  </span>
                  <span className="flex gap-1.5"><Button variant="outline" disabled={!parsedAmuxUrl || amuxTest === "testing"} onClick={() => void testAmux()}>测试连接</Button>
                    <Button variant="outline" disabled={!parsedAmuxUrl || !amuxDirty} onClick={() => void applyAmux()}>应用</Button></span>
                </div>
                <p className="text-muted-foreground text-xs">创作和运营默认连接本机，应用后立即重连。</p>
              </section>
              <section className={FORM}>
                <h3>数据</h3>
                <div className={ROW}>账号和检测记录<Button variant="outline" onClick={() => invoke("shell:revealDb")}>在访达中显示</Button></div>
              </section>
            </>}
          </div>
        )}
      </main>
    </div>
  );
}
