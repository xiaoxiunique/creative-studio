import { Brand } from './components';
import { Skeleton } from './components/ui/skeleton';
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAppState, useRoute } from "./api";
import { BrowserWindowChrome, ConfirmWindow, LoginWindow } from "./Chrome";
import { carriesFiles } from "./creation/composing";
import { Workbench } from "./workbench/Workbench";
import "./index.css";

// 文件拖到没人接的地方：拦下默认行为，免得整个窗口跳去打开那个文件（接住的地方已经 preventDefault 过）
for (const type of ["dragover", "drop"] as const) {
  document.addEventListener(type, (e) => {
    if (e.defaultPrevented || !e.dataTransfer || !carriesFiles(Array.from(e.dataTransfer.types))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  });
}

function Root() {
  const [route, navigate] = useRoute();
  const state = useAppState();
  if (route.path === "/login") return <LoginWindow />;
  if (route.path === "/browser") return <BrowserWindowChrome accountId={route.query.get("account") ?? ""} />;
  if (!state) return (
    <div role="status" className="flex h-screen items-center justify-center gap-4">
      <Brand size={56} />
      <div className="grid gap-2"><h1>拍板</h1><Skeleton className="h-2 w-28" /></div>
    </div>
  );
  if (route.path === "/confirm") return <ConfirmWindow state={state} />;
  return <Workbench state={state} route={route} navigate={navigate} />;
}

createRoot(document.getElementById("root")!).render(<TooltipProvider delayDuration={400}><Root /></TooltipProvider>);
