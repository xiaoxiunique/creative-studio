import { ArrowDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/ui/button';

export function ChatLog({ children, focus }: { children: ReactNode; focus?: string }) {
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const focused = useRef<string | undefined>(undefined);
  const lastHeight = useRef(0);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    const el = log.current!;
    if (focus && focused.current !== focus) {
      const card = el.querySelector<HTMLElement>('[data-work="' + CSS.escape(focus) + '"]');
      if (card) {
        focused.current = focus;
        follow.current = false;
        card.scrollIntoView({ block: 'center' });
        lastHeight.current = el.scrollHeight;
        lastTop.current = el.scrollTop;
        setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= 32);
      }
    }
    const bottom = () => {
      if (!follow.current) return;
      el.scrollTop = el.scrollHeight;
      lastHeight.current = el.scrollHeight;
      lastTop.current = el.scrollTop;
    };
    bottom();
    const observer = new ResizeObserver(bottom);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, [focus]);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !follow.current) return;
    el.scrollTop = el.scrollHeight;
    lastHeight.current = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, [children]);
  // 从作品库点进来时若卡片稍后抵达，停在作品卡上，随后交给用户自己滚动。
  useEffect(() => {
    if (!focus || focused.current === focus) return;
    const el = log.current;
    const card = el?.querySelector<HTMLElement>('[data-work="' + CSS.escape(focus) + '"]');
    if (!el || !card) return;
    focused.current = focus;
    follow.current = false;
    card.scrollIntoView({ block: 'center' });
    lastHeight.current = el.scrollHeight;
    lastTop.current = el.scrollTop;
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= 32);
  }, [focus, children]);
  return <div className="chat-history">
    <div className="chat-log" role="log" ref={log} onScroll={e => {
      const el = e.currentTarget;
      const grew = el.scrollHeight > lastHeight.current + 1;
      const scrolledUp = el.scrollTop < lastTop.current - 2;
      lastHeight.current = el.scrollHeight;
      lastTop.current = el.scrollTop;
      // 新消息或版本卡撑高内容时，不应把原本贴底的状态误判为“用户往上翻了”。
      if (grew && follow.current && !scrolledUp) {
        el.scrollTop = el.scrollHeight;
        lastTop.current = el.scrollTop;
        return;
      }
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
      setAway(!follow.current);
    }}>
      <div className="chat-stream">{children}</div>
    </div>
    {away && <Button className="chat-latest" size="sm" variant="outline" onClick={() => {
      follow.current = true;
      const el = log.current!;
      el.scrollTop = el.scrollHeight;
      lastHeight.current = el.scrollHeight;
      lastTop.current = el.scrollTop;
      setAway(false);
    }}><ArrowDown />回到最新</Button>}
  </div>;
}
