import { useCallback, useState } from "react";
import { Plus } from "lucide-react";
import { HEALTH_COLOR, type AppState } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { invoke } from "./api";
import { Avatar, PlatformBadge } from "./components";
import { XianyuImStatusCard, XianyuReplySettings } from "./XianyuIm";
import { XianyuItems } from "./XianyuItems";
import { XianyuLog } from "./XianyuLog";
import { XianyuBroker } from "./XianyuBroker";

type View = "service" | "items" | "broker" | "log";

const HEADER = "mx-auto w-full max-w-[1120px] px-[28px] pt-[34px] pb-[14px]";
const BODY = "mx-auto w-full max-w-[1120px] px-[28px] pt-[18px] pb-[40px]";

/** 左侧模式栏的「闲鱼」：账号切换；左栏客服窗口，右栏自动回复设置 */
export function XianyuMode({ state }: { state: AppState }) {
  const accounts = state.summaries.filter((summary) => summary.account.platform === "xianyu");
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>("service");
  const [dirty, setDirty] = useState(false);
  const [autoReply, setAutoReply] = useState<Record<string, boolean>>({});
  const current = accounts.find((summary) => summary.account.id === selected) ?? accounts[0];
  const status = current ? state.xianyuIm.find((item) => item.accountId === current.account.id) ?? null : null;
  const onDirtyChange = useCallback((value: boolean) => setDirty(value), []);
  const onEnabledChange = useCallback((id: string, value: boolean) => setAutoReply((map) => (map[id] === value ? map : { ...map, [id]: value })), []);

  const select = (id: string) => {
    if (id === current?.account.id) return;
    if (dirty && !window.confirm("自动回复设置还没保存，切换账号会丢掉这些改动。继续吗？")) return;
    setDirty(false);
    setSelected(id);
  };
  const changeView = (next: View) => {
    if (next === view) return;
    if (next !== "service" && dirty && !window.confirm(`自动回复设置还没保存，切到${next === "items" ? "商品" : next === "broker" ? "中介" : "记录"}会丢掉这些改动。继续吗？`)) return;
    setView(next);
  };
  const addAccount = () => void invoke("login:open", "xianyu");

  return (
    <div className="flex h-full flex-col bg-bg">
      <div className="flex-none border-b border-line bg-bg">
        <div className={HEADER}>
        <header className="flex items-start gap-[16px]">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold leading-[28px] tracking-[-0.02em]">闲鱼客服</h1>
            <div className="mt-[2px] text-[12px] text-fg-muted">
              {accounts.length} 个账号 · 客服在跑 {state.xianyuIm.length} 个{state.xianyuIm.some((item) => !item.visible) ? `（后台 ${state.xianyuIm.filter((item) => !item.visible).length} 个）` : ""}
            </div>
          </div>
          <span className="flex-1" />
          <Button variant="outline" size="sm" className="h-[28px] rounded-[8px] text-[12px]" onClick={addAccount}>
            <Plus data-icon="inline-start" /> 添加账号
          </Button>
        </header>

        {accounts.length > 1 && (
          <Tabs className="mt-[16px]" value={current?.account.id} onValueChange={select}>
            <TabsList variant="line">
              {accounts.map((summary) => (
                <TabsTrigger key={summary.account.id} value={summary.account.id}>
                  <Avatar account={summary.account} size={18} />
                  {summary.account.nickname}
                  <span className="inline-block size-[7px] rounded-full" style={{ background: HEALTH_COLOR[summary.health] }} />
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}

        {current && (
          <Tabs className="mt-[14px]" value={view} onValueChange={(value) => changeView(value as View)}>
            <TabsList variant="line">
              <TabsTrigger value="service">客服</TabsTrigger>
              <TabsTrigger value="items">商品</TabsTrigger>
              <TabsTrigger value="broker">中介</TabsTrigger>
              <TabsTrigger value="log">记录</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className={BODY}>
        {current ? view === "items" ? (
          <XianyuItems key={current.account.id} account={current.account} />
        ) : view === "broker" ? (
          <XianyuBroker key={current.account.id} account={current.account} accounts={accounts.map((summary) => summary.account)} />
        ) : view === "log" ? (
          <XianyuLog key={current.account.id} account={current.account} />
        ) : (
          <div className="grid grid-cols-[284px_minmax(0,1fr)] items-start gap-[26px]">
            <aside className="sticky top-[24px] flex min-w-0 flex-col gap-[14px]">
              <div className="flex items-center gap-[10px] px-[2px]">
                <Avatar account={current.account} size={36} />
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold">{current.account.nickname}</div>
                  <div className="mt-[1px] inline-flex items-center gap-[5px] text-[11px] text-fg-muted">
                    <span className="inline-block size-[7px] rounded-full" style={{ background: HEALTH_COLOR[current.health] }} />
                    闲鱼号 {current.account.uid}
                  </div>
                </div>
              </div>
              <XianyuImStatusCard account={current.account} status={status} autoReply={autoReply[current.account.id] ?? false} />
            </aside>
            <main className="min-w-0 max-w-[740px]">
              <XianyuReplySettings key={current.account.id} account={current.account} missingItems={status?.missingItems ?? []} onDirtyChange={onDirtyChange}
                onEnabledChange={(value) => onEnabledChange(current.account.id, value)} />
            </main>
          </div>
        ) : (
          <div className="grid place-items-center gap-[12px] py-[80px] text-center">
            <PlatformBadge platform="xianyu" size={40} />
            <h3>还没有闲鱼账号（0 个）</h3>
            <Button onClick={addAccount}>登录闲鱼账号</Button>
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
