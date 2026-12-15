import { bridge } from "../api";
import { blockInDemo } from "../workbench/DemoNotice";
import type { ReactElement, ReactNode } from 'react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from './ui/alert-dialog';

export function ConfirmAction({ children, title, description, action, danger, open, onOpenChange, onConfirm }: {
  children?: ReactElement; title: string; description: ReactNode; action: string;
  danger?: boolean; open?: boolean; onOpenChange?: (value: boolean) => void; onConfirm: () => void;
}) {
  return (
    <AlertDialog open={bridge.demo ? false : open} onOpenChange={bridge.demo ? blockInDemo : onOpenChange}>
      {children && <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant={danger ? 'destructive' : 'default'} onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
