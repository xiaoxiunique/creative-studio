import { useEffect, useState } from "react";
import { HEALTH_LABEL, platformInfo, type ImportResult, type ImportableAccount, type ImportableResult } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { invoke } from "./api";
import { PlatformMark } from "./components";

/** 「从薯薯导入」：只读列出薯薯里的账号，复制选中的分区后重新检测 */
export function ImportFromShushu({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [payload, setPayload] = useState<ImportableResult | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPayload(null);
    setError(null);
    void invoke<ImportableResult>("account:importable").then((value) => {
      setPayload(value);
      setPicked(value.accounts.map((account) => account.id));
    }).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [open]);

  const toggle = (account: ImportableAccount, checked: boolean) => {
    setPicked((current) => checked ? [...current, account.id] : current.filter((id) => id !== account.id));
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await invoke<ImportResult>("account:import", picked);
      if (result.errors.length > 0) {
        setError(result.errors.map((item) => `${item.nickname ?? item.id}：${item.error}`).join("\n"));
      } else {
        onOpenChange(false);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>从薯薯导入</DialogTitle>
          <DialogDescription>先退出薯薯，再选择要导入的账号。拾帧只读取元数据并复制分区，不会改动薯薯的数据。</DialogDescription>
        </DialogHeader>
        {payload && !payload.available && <p role="alert" className="text-destructive text-sm">{payload.reason ?? "没有找到薯薯的数据"}</p>}
        {payload?.available && payload.accounts.length === 0 && <p className="text-muted-foreground text-sm">薯薯里没有可导入的账号。</p>}
        {payload?.available && payload.accounts.length > 0 && (
          <>
            <div className="max-h-[320px] overflow-y-auto rounded-lg border border-border">
              {payload.accounts.map((account) => (
                <label key={account.id} className="flex items-center gap-[10px] px-[10px] py-[8px] border-t-[0.5px] border-border first:border-t-0 cursor-pointer">
                  <Checkbox checked={picked.includes(account.id)} onCheckedChange={(checked) => toggle(account, checked === true)} />
                  <PlatformMark platform={account.platform} />
                  <span className="flex-1 min-w-0">
                    <span className="block truncate font-semibold">{account.nickname} <span className="text-muted-foreground font-normal text-xs">{platformInfo(account.platform).label}</span></span>
                    <span className="block truncate text-muted-foreground text-xs">薯薯里的状态：{HEALTH_LABEL[account.sourceStatus]}{account.sourceDetail ? ` · ${account.sourceDetail}` : ""}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="flex items-center gap-[8px]">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setPicked(payload.accounts.map((account) => account.id))}>全选</Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setPicked([])}>清空</Button>
              <span className="flex-1" />
              <Button disabled={busy || picked.length === 0} onClick={() => void run()}>{busy ? "正在导入…" : `导入 ${picked.length} 个账号`}</Button>
            </div>
          </>
        )}
        {error && <p role="alert" className="text-destructive text-sm whitespace-pre-line">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
