/** 选题设置：发到哪些账号、自动发布、定位、照哪个项目做、音色、每天几条、时段、类别、几点排第二天 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import * as creation from "../creation/client";
import { platformLabel } from "../creation/rules";
import type { PublishAccount } from "../creation/types";
import * as client from "./client";
import { applyForm, formOf, type TopicForm } from "./settings";
import type { Topic } from "./types";

/** 每个平台选一个薯薯里能发的账号，或者不发 */
export function AccountPicker({ accounts, chosen, onChange }: {
  accounts: PublishAccount[]; chosen: Record<string, string>; onChange: (platform: string, accountId: string) => void;
}) {
  const platforms = [...new Set([...accounts.map((a) => a.platform), ...Object.keys(chosen)])];
  return (
    <>
      {platforms.map((p) => {
        const mine = accounts.filter((a) => a.platform === p);
        const missing = chosen[p] && !mine.some((a) => a.accountId === chosen[p]);
        return (
          <label key={p} className="flex items-center gap-[10px]">
            <span className="w-[64px] shrink-0 text-[13px] text-muted-foreground">{platformLabel(p)}</span>
            <select className="h-[34px] flex-1 rounded-[8px] border bg-background px-[8px] text-[14px]" value={chosen[p] ?? ""} onChange={(e) => onChange(p, e.target.value)}>
              <option value="">不发</option>
              {missing && <option value={chosen[p]}>{chosen[p]}（薯薯里没找到）</option>}
              {mine.map((a) => (
                <option key={a.accountId} value={a.accountId} disabled={!a.selectable}>{a.nickname}{a.selectable ? "" : `（${a.statusLabel}）`}</option>
              ))}
            </select>
          </label>
        );
      })}
    </>
  );
}

/** 自动发布的开关在页面顶上（开关前要先确认），这里不再放一个 */
export function TopicSettings({ topic, act }: { topic: Topic; act: (f: () => Promise<unknown>) => Promise<void> }) {
  const [accounts, setAccounts] = useState<PublishAccount[]>([]);
  const [f, setF] = useState<TopicForm>(() => formOf(topic));
  useEffect(() => { creation.publishAccounts().then(setAccounts).catch(() => setAccounts([])); }, []);
  // 换了选题、或者别处（运营 AI、手机）改过，表单跟着重来
  useEffect(() => setF(formOf(topic)), [JSON.stringify(topic)]);
  const set = (k: keyof TopicForm) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const dirty = JSON.stringify(f) !== JSON.stringify(formOf(topic));
  const ready = f.product.trim() && f.template.trim() && Object.values(f.accounts).some(Boolean);

  return (
    <div className="mx-auto flex max-w-[600px] flex-col gap-[16px] pb-[24px] text-[14px]">
      <Section title="发布">
        <AccountPicker accounts={accounts} chosen={f.accounts} onChange={(p, id) => setF((x) => ({ ...x, accounts: { ...x.accounts, [p]: id } }))} />
        <p className="text-[12px] leading-[1.6] text-muted-foreground">还没确认的条目确认时按这里的账号发；已经确认或发出去的不变。</p>
      </Section>
      <Section title="内容">
        <Row label="选题名"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.product} onChange={set("product")} /></Row>
        <Row label="定位"><Textarea className="px-[10px] py-[8px] text-[14px] leading-[1.55] md:text-[14px]" rows={6} value={f.positioning} onChange={set("positioning")} placeholder="讲什么、不讲什么、风格" /></Row>
        <Row label="类别"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.categories} onChange={set("categories")} placeholder="用顿号分开" /></Row>
        <Row label="照着做"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.template} onChange={set("template")} placeholder="项目名，比如 p-20261109-1555" /></Row>
        <Row label="音色"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.voice} onChange={set("voice")} placeholder="不填用模板的" /></Row>
      </Section>
      <Section title="排期">
        <Row label="每天几条"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.perDay} onChange={set("perDay")} /></Row>
        <Row label="工作日"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.weekday} onChange={set("weekday")} placeholder="12:00、17:30" /></Row>
        <Row label="周末"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.weekend} onChange={set("weekend")} placeholder="10:30、15:00" /></Row>
        <Row label="排第二天"><Input className="h-[34px] px-[10px] text-[14px] md:text-[14px]" value={f.planAt} onChange={set("planAt")} placeholder="18:00" /></Row>
        <p className="text-[12px] leading-[1.6] text-muted-foreground">时段改了从下一次排期开始用；已经排好的条目时间不动。</p>
      </Section>
      <div className="flex gap-[8px]">
        <Button className="h-[32px] px-[12px] text-[13px]" disabled={!dirty || !ready} onClick={() => act(() => client.saveTopic(applyForm(topic, f, accounts)))}>保存</Button>
        <Button variant="ghost" className="h-[32px] px-[12px] text-[13px]" disabled={!dirty} onClick={() => setF(formOf(topic))}>还原</Button>
      </div>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-[12px] rounded-[14px] border p-[16px]">
      <h4 className="text-[13px] font-semibold">{title}</h4>
      {children}
    </section>
  );
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-start gap-[10px]">
      <span className="w-[64px] shrink-0 pt-[8px] text-[13px] text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </label>
  );
}
