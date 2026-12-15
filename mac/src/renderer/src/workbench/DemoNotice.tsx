import { useEffect, useState } from "react";
import { bridge } from "../api";

const event = "demo-blocked";

/** 需要真实账号、弹确认框或切到设置的操作，在演示里只给一句提示。 */
export function blockInDemo() {
  if (!bridge.demo) return false;
  window.dispatchEvent(new Event(event));
  return true;
}

export function DemoNotice() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timer: number;
    const show = () => {
      setVisible(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => setVisible(false), 3200);
    };
    window.addEventListener(event, show);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(event, show);
    };
  }, []);
  return visible && (
    <div role="status" className="pointer-events-none fixed bottom-10 left-1/2 z-[100] -translate-x-1/2 rounded-full bg-command/90 px-4 py-2 text-xs text-white shadow-sm">
      演示环境不执行
    </div>
  );
}
