import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from '../http/router';
import type { ConversationTurn } from '../types';

const mailboxes = new Map<string, (message: string, materials: string[]) => void>();

export function interject(id: string, message: string, materials: string[] = []) {
  if (Array.isArray(materials) && materials.length && (!message || typeof message === 'string' && !message.trim())) message = '请参考补充素材';
  if (typeof message !== 'string' || !message.trim() || message.length > 2000) throw new HttpError(400, '请输入 1–2000 字');
  const send = mailboxes.get(id);
  if (!send) throw new HttpError(409, '助手不在对话中，请稍后发送');
  send(message.trim(), materials);
}

export function connectStudio(root: string, id: string, log: (line: string) => void, attach: (ids: string[], deliver: (paths: string[]) => void) => void) {
  const dir = join(root, '.studio');
  rmSync(dir, { force: true, recursive: true });
  mkdirSync(dir);
  const inbox = join(dir, 'inbox.json');
  const messages: string[] = [];
  const turns: ConversationTurn[] = [];
  writeFileSync(inbox, '[]');
  const read = (file: string) => {
    const path = join(dir, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    return stat?.isFile() && stat.size < 1024 * 1024 ? readFileSync(path, 'utf8') : '';
  };
  let processed = 0, question = '', last = '';
  const report = (text: string) => {
    if (text && last !== text) log(last = text.slice(0, 1600));
  };
  const poll = () => {
    const lines = read('events').split('\n');
    while (processed < lines.length - 1) {
      const line = lines[processed++];
      try {
        const event = JSON.parse(line);
        if (typeof event.question === 'string') {
          question = event.question.slice(0, 1500);
          report('等你回复：' + question);
        } else if (typeof event.text === 'string') {
          report(event.text);
          if (/^[a-f0-9-]{36}$/.test(event.image)) {
            const path = join(dir, event.image);
            const stat = lstatSync(path, { throwIfNoEntry: false });
            if (!stat?.isFile() || stat.size > 8388608) continue;
            const bytes = readFileSync(path);
            const mime = bytes[0] === 255 && bytes[1] === 216 ? 'jpeg' : bytes.readUInt32BE() === 0x89504e47 ? 'png' : null;
            if (mime) {
              const name = id + '-' + event.image + '.' + mime;
              const dest = join(root, '..', 'previews');
              mkdirSync(dest, { recursive: true });
              writeFileSync(join(dest, name), bytes, { flag: 'wx' });
              report('preview:' + name);
            }
          }
        }
      } catch { /* Ignore malformed or incomplete tool announcements. */ }
    }
  };
  const timer = setInterval(poll, 250);
  mailboxes.set(id, (message, materialIds) => {
    poll();
    const deliver = (paths: string[]) => {
      const delivered = paths.length ? message + '\n本次附件（按选择顺序）：' + JSON.stringify(paths) : message;
      const tmp = inbox + crypto.randomUUID();
      try {
        writeFileSync(tmp, JSON.stringify([...messages, delivered]), { flag: 'wx' });
        renameSync(tmp, inbox);
      } finally { rmSync(tmp, { force: true }); }
      messages.push(delivered);
    };
    if (materialIds.length) attach(materialIds, deliver);
    else deliver([]);
    turns.push({ message, materialIds, reply: '', question });
    question = '';
    report('你：' + message);
  });
  return {
    turns,
    unread: () => messages.slice(Number(read('seen')) || 0),
    close() { clearInterval(timer); mailboxes.delete(id); poll(); },
    onLog(line: string) {
      if (question) return;
      // Do not relay shell commands, tool results, reasoning, or raw JSON.
      try {
        const e = JSON.parse(line);
        if (e.type === 'item.completed' && e.item?.type === 'agent_message') report(e.item.text);
        if (e.type === 'item.started' && e.item?.type === 'command_execution') {
          const cmd = e.item.command ?? '';
          report(/ffprobe/.test(cmd) ? '读取媒体信息' : /ffmpeg/.test(cmd) ? '处理音画' : '正在操作作品文件');
        }
        if (e.type === 'assistant' || e.type === 'message_end') {
          for (const part of e.message?.content ?? e.message?.parts ?? []) {
            if (part.type === 'text') report(part.text);
            if (part.type === 'tool_use' || part.type === 'tool_call') report('正在使用工具 · ' + part.name);
          }
        }
      } catch { /* non-JSON CLI diagnostics are not user messages */ }
    },
  };
}
