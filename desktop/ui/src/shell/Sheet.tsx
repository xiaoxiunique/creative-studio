import type { ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '../components/ui/dialog';

export function Sheet({ label, onClose, children }: { label: string; onClose(): void; children: ReactNode }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="sheet block max-h-[90vh] overflow-auto overscroll-contain px-6 pt-6 pb-0 sm:max-w-[680px]"
      aria-describedby={undefined} showCloseButton={false}>
      <DialogTitle className="sr-only">{label}</DialogTitle>
      {children}
    </DialogContent>
  </Dialog>;
}
