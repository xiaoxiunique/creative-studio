/** AI 回复按 Markdown 排（创作、运营的对话共用）；样式是 styles.css 的 `.md`。链接由主进程拦下用浏览器打开 */
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

export function Md({ text, className }: { text: string; className?: string }) {
  return <div className={cn("md", className)}><Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown></div>;
}
