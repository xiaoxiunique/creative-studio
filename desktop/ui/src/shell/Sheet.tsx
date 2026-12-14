import type { ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '../components/ui/dialog';

export function Sheet({ label, onClose, width = 680, className, children }:
  { label: string; onClose(): void; width?: number; className?: string; children: ReactNode }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className={`sheet block max-h-[90vh] overflow-auto overscroll-contain px-6 pt-6 pb-0 ${className ?? ''}`}
      style={{ maxWidth: `min(${width}px, calc(100% - 2rem))` }}
      aria-describedby={undefined} showCloseButton={false}>
      <DialogTitle className="sr-only">{label}</DialogTitle>
      {children}
    </DialogContent>
  </Dialog>;
}
