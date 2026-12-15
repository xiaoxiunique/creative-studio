import {
  AppWindow, Copy, Bot, BriefcaseBusiness, ChartNoAxesColumn, Clapperboard, Clock, Cpu, Ellipsis, ExternalLink, Eye, EyeOff, Fish, LogIn, Plus, RefreshCw, Shield, SquareTerminal, Trash2, User, X,
  Tags, type LucideIcon,
} from "lucide-react";

// 线条图标（lucide，跟随文字颜色）。按名字取，调用处不用各自 import
const ICONS = {
  refresh: RefreshCw,
  copy: Copy,
  plus: Plus,
  more: Ellipsis,
  external: ExternalLink,
  eye: Eye,
  eyeOff: EyeOff,
  close: X,
  login: LogIn,
  trash: Trash2,
  tags: Tags,
  shield: Shield,
  window: AppWindow,
  cpu: Cpu,
  bot: Bot,
  person: User,
  fish: Fish,
  film: Clapperboard,
  terminal: SquareTerminal,
  chart: ChartNoAxesColumn,
  briefcase: BriefcaseBusiness,
  clock: Clock,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size, className }: { name: IconName; size?: number; className?: string }) {
  const Svg = ICONS[name];
  return <Svg className={className} size={size ?? 16} strokeWidth={1.5} aria-hidden="true" />;
}
