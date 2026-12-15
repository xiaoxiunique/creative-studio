import { useId, useMemo, useState, type ReactNode } from "react";
import { Globe, LayoutGrid } from "lucide-react";
import { AvatarFallback, AvatarImage, Avatar as UiAvatar } from "@/components/ui/avatar";
import { Badge as UiBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardAction, CardContent, CardDescription, CardHeader, CardTitle, Card as UiCard } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyHeader, Empty as UiEmpty } from "@/components/ui/empty";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Icon, type IconName } from "./icons";
import { platformLogo } from "./platformLogo";
import { formatCount, formatSigned } from "@shared/health";
import { HEALTH_LABEL, isPlatformId, platformInfo, type Account, type Health, type ToolKind } from "@shared/types";

/** 拍板：与应用图标相同的单色场记板，板身上的对勾镂空。 */
export function Brand({ size = 36 }: { size?: number }) {
  const mask = "brand" + useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <svg width={size} height={size} viewBox="176 176 688 688" fill="currentColor" aria-hidden="true">
      <mask id={mask}>
        <rect x="176" y="176" width="688" height="688" fill="white" />
        <path d="M392 652 480 734 640 564" fill="none" stroke="black" strokeWidth="64" strokeLinecap="round" strokeLinejoin="round" />
      </mask>
      <g mask={`url(#${mask})`}>
        <g transform="rotate(-12 222 426)">
          <path d="M252 318H416L362 426H252A26 26 0 0 1 226 400V344A26 26 0 0 1 252 318Z" />
          <path d="M462 318H616L562 426H408Z" />
          <path d="M662 318H804A26 26 0 0 1 830 344V400A26 26 0 0 1 804 426H608Z" />
        </g>
        <path d="M228 462H796A24 24 0 0 1 820 486V756A84 84 0 0 1 736 840H288A84 84 0 0 1 204 756V486A24 24 0 0 1 228 462Z" />
      </g>
    </svg>
  );
}

export const HEALTH_COLOR: Record<Health, string> = {
  ok: 'var(--success)', expired: 'var(--destructive)', banned: 'var(--destructive)',
  verify: 'var(--warning)', error: 'var(--warning)', unchecked: 'var(--muted-foreground)',
};

export function PlatformMark({ platform, size = 18, standalone = false }: { platform: string; size?: number; standalone?: boolean }) {
  if (!isPlatformId(platform)) {
    const Fallback = platform === "all" ? LayoutGrid : Globe;
    return <Fallback size={size} className="shrink-0 text-muted-foreground" aria-hidden={!standalone}
      aria-label={standalone ? platform || "未知平台" : undefined} />;
  }
  const { label } = platformInfo(platform);
  return (
    <img className="block flex-none rounded-[22%] ring-[0.5px] ring-neutral-500/30" draggable={false}
      src={platformLogo(platform)} width={size} height={size} title={label} alt={standalone ? label : ""} />
  );
}

export function StatusPill({ health }: { health: Health }) {
  return (
    <UiBadge variant="outline" className="border-transparent" style={{ color: HEALTH_COLOR[health], background: `color-mix(in srgb, ${HEALTH_COLOR[health]} 11%, transparent)` }}>
      <span className="inline-block size-[7px] rounded-full" style={{ background: "currentColor" }} />
      {HEALTH_LABEL[health]}
    </UiBadge>
  );
}

export function KindTag({ kind }: { kind: ToolKind }) {
  const label = { read: "读", write: "写", secret: "敏感", ui: "交互" }[kind];
  const color = { read: "var(--muted-foreground)", write: "var(--warning)", secret: "var(--destructive)", ui: "var(--foreground)" }[kind];
  return <UiBadge variant="outline" style={{ color, borderColor: "var(--border)" }}>{label}</UiBadge>;
}

export function Avatar({ account, size = 26 }: { account: Account; size?: number }) {
  return (
    <UiAvatar style={{ width: size, height: size }}>
      {account.avatarUrl && <AvatarImage src={account.avatarUrl} referrerPolicy="no-referrer" alt="" />}
      <AvatarFallback style={{ fontSize: size * 0.45 }} className="font-bold">
        {account.nickname.slice(0, 1)}
      </AvatarFallback>
    </UiAvatar>
  );
}

export function Card({ title, subtitle, accessory, children }: { title: string; subtitle?: string; accessory?: ReactNode; children: ReactNode }) {
  return (
    <UiCard>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {subtitle && <CardDescription>{subtitle}</CardDescription>}
        {accessory && <CardAction>{accessory}</CardAction>}
      </CardHeader>
      <CardContent className="flex flex-col gap-3.5">{children}</CardContent>
    </UiCard>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <UiEmpty className="border border-dashed">
      <EmptyHeader><div className="text-muted-foreground mb-2"><Brand size={44} /></div><div className="text-sm text-muted-foreground">{children}</div></EmptyHeader>
    </UiEmpty>
  );
}

/** 近 30 天单指标折线：2px 线、十字准星 + 悬浮提示；全 0 时写明是 0 */
export function TrendChart({ points, title, signed }: { points: Array<{ day: string; value: number }>; title: string; signed: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 720, height = 170, padLeft = 44, padRight = 12, padTop = 18, padBottom = 24;
  const layout = useMemo(() => {
    const values = points.map((p) => p.value);
    let min = Math.min(0, ...values), max = Math.max(0, ...values);
    if (min === max) max = min + 1;
    const x = (i: number) => padLeft + (points.length === 1 ? (width - padLeft - padRight) / 2 : (i / (points.length - 1)) * (width - padLeft - padRight));
    const y = (v: number) => padTop + (1 - (v - min) / (max - min)) * (height - padTop - padBottom);
    return { min, max, x, y };
  }, [points]);
  const fmt = (v: number) => (signed ? formatSigned(v) : formatCount(v));
  const path = points.map((p, i) => `${i ? "L" : "M"}${layout.x(i).toFixed(1)},${layout.y(p.value).toFixed(1)}`).join(" ");
  const ticks = [layout.min, (layout.min + layout.max) / 2, layout.max];
  const hovered = hover !== null ? points[hover] : null;
  return (
    <svg className="w-full h-[170px]" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}趋势`}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(event) => {
        const box = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
        const px = ((event.clientX - box.left) / box.width) * width;
        let best = 0;
        points.forEach((_, i) => { if (Math.abs(layout.x(i) - px) < Math.abs(layout.x(best) - px)) best = i; });
        setHover(best);
      }}>
      {ticks.map((tick, i) => (
        <g key={i}>
          <line x1={padLeft} x2={width - padRight} y1={layout.y(tick)} y2={layout.y(tick)} className="stroke-muted-foreground/22 stroke-1" />
          <text x={padLeft - 6} y={layout.y(tick) + 4} textAnchor="end" className="fill-muted-foreground text-caption">{formatCount(Math.round(tick))}</text>
        </g>
      ))}
      {points.map((p, i) => (i % 7 === 0 || i === points.length - 1) && (
        <text key={p.day} x={layout.x(i)} y={height - 6} textAnchor="middle" className="fill-muted-foreground text-caption">{p.day.slice(5)}</text>
      ))}
      <path d={path} className="fill-none stroke-primary stroke-2 [stroke-linejoin:round]" />
      {points.length === 1 && <circle cx={layout.x(0)} cy={layout.y(points[0].value)} r={4} className="fill-primary stroke-card stroke-2" />}
      {hovered && hover !== null && (
        <g>
          <line x1={layout.x(hover)} x2={layout.x(hover)} y1={padTop} y2={height - padBottom} className="stroke-muted-foreground [stroke-dasharray:3_3]" />
          <circle cx={layout.x(hover)} cy={layout.y(hovered.value)} r={4} className="fill-primary stroke-card stroke-2" />
          <g transform={`translate(${Math.min(Math.max(layout.x(hover), padLeft + 70), width - 80)}, 2)`}>
            <rect x={-70} y={0} width={140} height={18} rx={5} className="fill-card stroke-border" />
            <text x={0} y={13} textAnchor="middle" className="fill-foreground text-caption font-semibold">{hovered.day.slice(5)} · {title} {fmt(hovered.value)}</text>
          </g>
        </g>
      )}
    </svg>
  );
}

/** 只有图标的按钮（悬停出提示文字），用来收起次要操作 */
export function IconButton({ icon, label, onClick, disabled, spinning }: {
  icon: IconName; label: string; onClick: () => void; disabled?: boolean; spinning?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={label} disabled={disabled} onClick={onClick}>
          <Icon name={icon} className={spinning ? "animate-spin" : undefined} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export interface MenuItem {
  label: string;
  icon: IconName;
  onSelect: () => void;
  danger?: boolean;
}

/** 「⋯」菜单：不常用的操作都收在这里 */
export function MoreMenu({ items, label = "更多操作" }: { items: MenuItem[]; label?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={label}><Icon name="more" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          {items.map((item) => (
            <DropdownMenuItem key={item.label} variant={item.danger ? "destructive" : "default"} onSelect={item.onSelect}>
              <Icon name={item.icon} /> {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
