/**
 * 账号菜单「授权用的微信」：电脑上开着几个微信（比如微信副本登着家人的号）时，指定这个账号续登录找哪个微信授权。
 */
import { useEffect, useState } from "react";
import type { Account } from "@shared/types";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { invoke } from "./api";
import type { WechatCopyStatus } from "./WechatCopySection";

const NONE = "__none";

export function LoginWechatDialog({ account, open, onOpenChange }: { account: Account; open: boolean; onOpenChange: (open: boolean) => void }) {
  const current = account.extra?.loginWechat ?? "";
  const [choice, setChoice] = useState(current || NONE);
  const [wechats, setWechats] = useState<string[] | null>(null);
  useEffect(() => {
    if (!open) return;
    setChoice(current || NONE);
    setWechats(null);
    void invoke<WechatCopyStatus>("wechatCopy:status").then((s) => setWechats(s.wechats.map((w) => w.wechat)));
  }, [open]);
  const options = [...new Set([...(wechats ?? []), ...(current ? [current] : [])])];
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>「{account.nickname}」续登录用哪个微信授权</AlertDialogTitle>
          <AlertDialogDescription>
            电脑上开着几个微信（比如设置页做的微信副本登着家人的号）时选这个账号的那个，续登录就只找它。
            只开一个微信时选「不指定」。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Select value={choice} onValueChange={setChoice}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={NONE}>不指定（用电脑上开着的那个）</SelectItem>
              {options.map((w) => <SelectItem key={w} value={w}>{w}{wechats && !wechats.includes(w) ? "（现在没开）" : ""}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
        {wechats === null && <p className="text-muted-foreground text-xs">正在看电脑上开着哪些微信…</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={() => void invoke("account:loginWechat", account.id, choice === NONE ? "" : choice)}>保存</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
