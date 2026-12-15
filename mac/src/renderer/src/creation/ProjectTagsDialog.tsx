import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { CreationProject } from './types';

export function ProjectTagsDialog({ project, onSave, onClose }: {
  project: CreationProject;
  onSave: (name: string, tags: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const original = (project.tags ?? []).join('\n');
  const [text, setText] = useState(original);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const save = async () => {
    setSaving(true);
    setFailed(false);
    try {
      await onSave(project.name, text.split('\n').map(tag => tag.trim()).filter(Boolean));
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <DialogContent showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>编辑项目标签</DialogTitle>
          <DialogDescription>每行一个标签，保存后可在项目列表中筛选。清空后保存可移除所有标签。</DialogDescription>
        </DialogHeader>
        <Textarea aria-label="项目标签" className="max-h-[40vh]" value={text} disabled={saving}
          onChange={e => setText(e.target.value)} />
        {failed && <p role="alert" className="text-destructive">标签保存失败，请重试。</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>取消</Button>
          <Button onClick={save} disabled={saving || text === original}>{saving ? '保存中…' : '保存'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
