import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Avatar, PlatformMark } from '../components';
import { Thumb } from '../creation/ProjectList';
import { OpsLibrary } from './Library';
/** 选题设置：发到哪些账号、自动发布、定位、照哪个项目做、音色、每天几条、时段、类别、几点排第二天 */
import { useContext, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import * as creation from "../creation/client";
import { platformLabel } from "../creation/rules";
import type { PublishAccount } from "../creation/types";
import * as client from "./client";
import { applyForm, formOf, type TopicForm } from "./settings";
import type { Topic } from "./types";

export function usePublishAccounts() {
  const [accounts, setAccounts] = useState<PublishAccount[]>([]);
  const [notice, setNotice] = useState("正在读取发布账号…");
  useEffect(() => {
    let active = true;
    creation.publishAccounts().then(rows => {
      if (!active) return;
      setAccounts(rows);
      setNotice(rows.length ? "" : "还没有发布账号，请先到「账号」添加。");
    }).catch(error => {
      if (active) setNotice(error instanceof Error ? error.message : "无法读取账号，请在「设置 → 给 AI 用」检查 MCP 服务。");
    });
    return () => { active = false; };
  }, []);
  return { accounts, notice };
}

/** 每个平台选一个拍板里能发的账号，或者不发 */
export function AccountPicker({ accounts, chosen, onChange }: {
  accounts: PublishAccount[]; chosen: Record<string, string>; onChange: (platform: string, accountId: string) => void;
}) {
  const { summaries } = useContext(OpsLibrary);
  const platforms = [...new Set([...accounts.map((a) => a.platform), ...Object.keys(chosen)])];
  return (
    <>
      {platforms.map((p) => {
        const mine = accounts.filter((a) => a.platform === p);
        const missing = chosen[p] && !mine.some((a) => a.accountId === chosen[p]);
        return (
          <label key={p} className="flex items-center gap-[10px]">
            <span className="w-24 shrink-0 flex items-center gap-2 text-sm"><PlatformMark platform={p} />{platformLabel(p)}</span>
            <Select value={chosen[p] || 'none'} onValueChange={value => onChange(p, value === 'none' ? '' : value)}>
              <SelectTrigger className="flex-1 min-w-0"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">不发</SelectItem>
                {missing && <SelectItem value={chosen[p]}>拍板里没找到这个账号</SelectItem>}
                {mine.map(a => {
                  const account = summaries.find(s => s.account.id === a.accountId)?.account;
                  return (
                    <SelectItem key={a.accountId} value={a.accountId} disabled={!a.selectable}>
                      {account ? <Avatar account={account} size={20} /> : <PlatformMark platform={p} />}
                      {a.nickname}{!a.selectable && `（${a.statusLabel}）`}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </label>
        );
      })}
    </>
  );
}

/** 自动发布的开关在页面顶上（开关前要先确认），这里不再放一个 */
export function TopicSettings({ topic, act }: { topic: Topic; act: (f: () => Promise<unknown>) => Promise<void> }) {
  const { accounts, notice } = usePublishAccounts();
  const [f, setF] = useState<TopicForm>(() => formOf(topic));
  // 换了选题、或者别处（运营 AI、手机）改过，表单跟着重来
  useEffect(() => setF(formOf(topic)), [JSON.stringify(topic)]);
  const set = (k: keyof TopicForm) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const dirty = JSON.stringify(f) !== JSON.stringify(formOf(topic));
  const ready = f.product.trim() && f.template.trim() && Object.values(f.accounts).some(Boolean);

  return (
    <div className="mx-auto flex max-w-[600px] flex-col gap-[16px] pb-[24px] text-sm">
      <Section title="发布">
        {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
        <AccountPicker accounts={accounts} chosen={f.accounts} onChange={(p, id) => setF((x) => ({ ...x, accounts: { ...x.accounts, [p]: id } }))} />
        <p className="text-xs leading-[1.6] text-muted-foreground">还没确认的条目确认时按这里的账号发；已经确认或发出去的不变。</p>
      </Section>
      <Section title="内容">
        <Row label="选题名"><Input className="h-[34px] px-[10px] text-sm md:text-sm" value={f.product} onChange={set("product")} /></Row>
        <Row label="定位"><Textarea className="px-[10px] py-[8px] text-sm leading-[1.55] md:text-sm" rows={6} value={f.positioning} onChange={set("positioning")} placeholder="讲什么、不讲什么、风格" /></Row>
        <Row label="类别"><Input className="h-[34px] px-[10px] text-sm md:text-sm" value={f.categories} onChange={set("categories")} placeholder="用顿号分开" /></Row>
        <ProjectPicker value={f.template} onChange={template => setF(x => ({ ...x, template }))} />
        <Row label="音色"><Input className="h-[34px] px-[10px] text-sm md:text-sm" value={f.voice} onChange={set("voice")} placeholder="不填用模板的" /></Row>
      </Section>
      <Section title="排期">
        <Row label="每天几条"><Input className="h-[34px] px-[10px] text-sm md:text-sm" value={f.perDay} onChange={set("perDay")} /></Row>
        <Row label="工作日"><Input className="h-[34px] px-[10px] text-sm md:text-sm" value={f.weekday} onChange={set("weekday")} placeholder="12:00、17:30" /></Row>
        <Row label="周末"><Input className="h-[34px] px-[10px] text-sm md:text-sm" value={f.weekend} onChange={set("weekend")} placeholder="10:30、15:00" /></Row>
        <Row label="排第二天"><Input className="h-[34px] px-[10px] text-sm md:text-sm" value={f.planAt} onChange={set("planAt")} placeholder="18:00" /></Row>
        <p className="text-xs leading-[1.6] text-muted-foreground">时段改了从下一次排期开始用；已经排好的条目时间不动。</p>
      </Section>
      <div className="flex gap-[8px]">
        <Button className="h-[32px] px-[12px] text-sm" disabled={!dirty || !ready} onClick={() => act(() => client.saveTopic(applyForm(topic, f, accounts)))}>保存</Button>
        <Button variant="ghost" className="h-[32px] px-[12px] text-sm" disabled={!dirty} onClick={() => setF(formOf(topic))}>还原</Button>
      </div>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-[12px] rounded-xl border p-[16px]">
      <h4 className="text-sm font-semibold">{title}</h4>
      {children}
    </section>
  );
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-start gap-[10px]">
      <span className="w-[64px] shrink-0 pt-[8px] text-sm text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </label>
  );
}

export function ProjectPicker({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const { projects, config } = useContext(OpsLibrary);
  return (
    <Row label="照着做">
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-full min-w-0"><SelectValue placeholder="选择创作项目" /></SelectTrigger>
        <SelectContent position="popper" className="max-h-72 max-w-[400px]">
          {value && !projects.some(p => p.name === value) && <SelectItem value={value}>原项目</SelectItem>}
          {projects.map(p => (
            <SelectItem key={p.name} value={p.name} textValue={p.title}>
              <Thumb className="w-5 h-6 shrink-0 overflow-hidden rounded-sm" name={p.name}
                url={config && p.latest?.cover ? creation.mediaUrl(config, p.name, p.latest.cover) : undefined} />
              <span className="truncate max-w-[240px]">{p.title || '未命名项目'}</span>
            </SelectItem>
          ))}
          {!projects.length && <div className="p-2 text-muted-foreground">还没有创作项目</div>}
        </SelectContent>
      </Select>
    </Row>
  );
}
