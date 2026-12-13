import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from './ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible';

export function Disclosure({ title, children, className }: { title: ReactNode; children: ReactNode; className?: string }) {
  return <Collapsible className={className}>
    <CollapsibleTrigger asChild>
      <Button type="button" variant="ghost" size="sm" className="group max-w-full">
        <span className="truncate">{title}</span>
        <ChevronDown data-icon="inline-end" className="group-aria-expanded:rotate-180" />
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>;
}
