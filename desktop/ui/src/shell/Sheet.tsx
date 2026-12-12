import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Sheet({ label, onClose, children }: { label: string; onClose(): void; children: ReactNode }) {
  return createPortal(
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label} onClick={e => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.getElementById('s-app')!,
  );
}
