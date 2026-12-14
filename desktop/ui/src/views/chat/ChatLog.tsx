import { ArrowDown } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/ui/button';

export function ChatLog({ children }: { children: ReactNode }) {
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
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
