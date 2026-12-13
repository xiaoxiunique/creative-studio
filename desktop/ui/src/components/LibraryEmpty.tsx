import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from './ui/empty';
import type { LucideIcon } from 'lucide-react';

export function LibraryEmpty({ icon: Icon, title, hint }: { icon: LucideIcon; title: string; hint: string }) {
  return <Empty className="mt-5 border">
    <EmptyHeader>
      <EmptyMedia variant="icon"><Icon /></EmptyMedia>
      <EmptyTitle>{title}</EmptyTitle>
      <EmptyDescription>{hint}</EmptyDescription>
    </EmptyHeader>
  </Empty>;
}
