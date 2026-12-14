/** 新选题：名字、定位、每个平台选一个薯薯里能发的账号、照哪个项目做、音色、每天几条、时段、类别 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import * as creation from "../creation/client";
import type { PublishAccount } from "../creation/types";
import * as client from "./client";
import { list } from "./settings";
import { AccountPicker, Row, Section } from "./TopicSettings";

const NAME = /^[a-z0-9-]{1,40}$/;
const WEEKDAY = "12:00、17:30、20:00、21:45";
const WEEKEND = "10:30、15:00、20:00、22:00";

export function NewTopic({ onClose, onCreated, act }: { onClose: () => void; onCreated: (name: string) => void; act: (f: () => Promise<unknown>) => Promise<void> }) {
  const [accounts, setAccounts] = useState<PublishAccount[]>([]);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [f, setF] = useState({ name: "", product: "", positioning: "", template: "", voice: "", perDay: "4", weekday: WEEKDAY, weekend: WEEKEND, categories: "" });
  useEffect(() => { creation.publishAccounts().then(setAccounts).catch(() => setAccounts([])); }, []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const missing = [
    !f.product.trim() && "选题名", !NAME.test(f.name) && "英文短名", !Object.values(chosen).some(Boolean) && "至少一个账号", !f.template.trim() && "照着做的项目",
  ].filter((x): x is string => !!x);
  const ready = missing.length === 0;

  const submit = () =>
    act(async () => {
      await client.createTopic({
        name: f.name, product: f.product.trim(), positioning: f.positioning.trim(), template: f.template.trim(), voice: f.voice.trim(),
        perDay: Number(f.perDay) || 4, slots: { weekday: list(f.weekday), weekend: list(f.weekend) }, categories: list(f.categories),
        accounts: Object.entries(chosen).filter(([, id]) => id).map(([platform, accountId]) => ({
          platform, accountId, nickname: accounts.find((a) => a.accountId === accountId)?.nickname ?? "",
        })),
        autoPublish: false,
      });
      onCreated(f.name);
    });

  const INPUT = "h-[34px] px-[10px] text-[14px] md:text-[14px]";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* 默认的 sm:max-w-sm 会把它挤成 384px，这里一起改掉；中间滚，按钮固定在底下 */}
      <DialogContent className="flex max-h-[min(760px,calc(100vh-48px))] w-[600px] max-w-[calc(100%-48px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[600px]">
        <DialogHeader className="shrink-0 border-b px-[22px] py-[18px]">
          <DialogTitle className="text-[17px] font-semibold">新选题</DialogTitle>
          <DialogDescription className="text-[13px]">一个选题 = 每个平台发到一个账号。建好后运营 AI 每天按定位排第二天的视频。</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-[14px] overflow-y-auto px-[22px] py-[18px] text-[14px]">
          <Section title="选题">
            <Row label="选题名"><Input className={INPUT} placeholder="比如 柯南" value={f.product} onChange={set("product")} /></Row>
            <Row label="英文短名">
              <Input className={INPUT} placeholder="a-z、0-9、-，比如 conan" value={f.name} onChange={set("name")} />
              {f.name && !NAME.test(f.name) && <p className="mt-[4px] text-[12px] text-bad">只能用小写字母、数字和 -</p>}
            </Row>
            <Row label="定位"><Textarea className="px-[10px] py-[8px] text-[14px] leading-[1.55] md:text-[14px]" rows={4} placeholder="讲什么、不讲什么、风格" value={f.positioning} onChange={set("positioning")} /></Row>
            <Row label="类别"><Input className={INPUT} placeholder="用顿号分开，比如 历史大事件、国际局势" value={f.categories} onChange={set("categories")} /></Row>
          </Section>
          <Section title="发到哪些账号">
            <AccountPicker accounts={accounts} chosen={chosen} onChange={(p, id) => setChosen((c) => ({ ...c, [p]: id }))} />
          </Section>
          <Section title="怎么做">
            <Row label="照着做"><Input className={INPUT} placeholder="创作里的项目名，比如 p-20261109-1555" value={f.template} onChange={set("template")} /></Row>
            <Row label="音色"><Input className={INPUT} placeholder="不填用模板的" value={f.voice} onChange={set("voice")} /></Row>
          </Section>
          <Section title="排期">
            <Row label="每天几条"><Input className={INPUT} value={f.perDay} onChange={set("perDay")} /></Row>
            <Row label="工作日"><Input className={INPUT} value={f.weekday} onChange={set("weekday")} /></Row>
            <Row label="周末"><Input className={INPUT} value={f.weekend} onChange={set("weekend")} /></Row>
          </Section>
        </div>
        <div className="flex shrink-0 items-center gap-[10px] border-t px-[22px] py-[14px]">
          <span className="text-[12px] text-muted-foreground">{ready ? "建好后自动发布是关着的：做好的视频等你确认才发" : "还差：" + missing.join("、")}</span>
          <div className="flex-1" />
          <Button variant="outline" className="h-[32px] px-[12px] text-[13px]" onClick={onClose}>取消</Button>
          <Button className="h-[32px] px-[14px] text-[13px]" disabled={!ready} onClick={submit}>建好，开始排期</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
