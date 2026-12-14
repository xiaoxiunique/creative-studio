import { ArrowDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/ui/button';

export function ChatLog({ children, focus }: { children: ReactNode; focus?: string }) {
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const focused = useRef<string | undefined>(undefined);
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    const el = log.current!;
    const bottom = () => { if (follow.current) el.scrollTop = el.scrollHeight; };
    bottom();
    const observer = new ResizeObserver(bottom);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  // 从作品库点进来时停在作品卡上，随后交给用户自己滚动。
  useEffect(() => {
    if (!focus || focused.current === focus) return;
    const card = log.current?.querySelector<HTMLElement>('[data-work="' + CSS.escape(focus) + '"]');
    if (!card) return;
    focused.current = focus;
    follow.current = false;
    card.scrollIntoView({ block: 'center' });
    setAway(true);
  }, [focus, children]);
  return <div className="chat-history">
    <div className="chat-log" role="log" ref={log} onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
      setAway(!follow.current);
    }}>
      <div className="chat-stream">{children}</div>
    </div>
    {away && <Button className="chat-latest" size="sm" variant="outline" onClick={() => {
      follow.current = true;
      log.current!.scrollTop = log.current!.scrollHeight;
      setAway(false);
    }}><ArrowDown />回到最新</Button>}
  </div>;
}
