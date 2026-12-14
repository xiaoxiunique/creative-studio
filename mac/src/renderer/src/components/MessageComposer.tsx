import type { ComponentProps, ReactNode } from 'react';
import { ArrowUp, LoaderCircle } from 'lucide-react';
import { shouldSend } from '../creation/composing';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';

export function MessageComposer({ children, tools, ready, sending, onSend, ...input }: {
  children?: ReactNode; tools?: ReactNode; ready: boolean; sending?: boolean; onSend: () => void;
} & ComponentProps<'textarea'>) {
  return (
    <div className="mx-4 mb-4 mt-2 flex flex-none flex-col gap-2 rounded-xl border bg-card p-3 shadow-sm focus-within:border-foreground/40">
      {children}
      <Textarea {...input} rows={2}
        className="max-h-[140px] min-h-10 resize-none border-0 bg-transparent p-0 text-sm leading-normal shadow-none focus-visible:ring-0 dark:bg-transparent"
        onKeyDown={e => {
          if (!shouldSend({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
          e.preventDefault();
          if (ready) onSend();
        }}
      />
      <div className="flex items-center justify-between gap-2">
        {tools}
        <Button size="icon" className="ml-auto rounded-full" aria-label={sending ? '发送中' : '发送'}
          title="Enter 发送，Shift+Enter 换行" disabled={!ready} onClick={onSend}>
          {sending ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
        </Button>
      </div>
    </div>
  );
}
