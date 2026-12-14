import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from '../events';
import { HttpError } from '../http/router';
import type { ConversationTurn } from '../types';

type Delivery = { batchId?: string; interrupt?: boolean };
const mailboxes = new Map<string, (message: string, materials: string[], options: Delivery) => void>();

export const canInterject = (id: string) => mailboxes.has(id);

export function interject(id: string, message: string, materials: string[] = [], options: Delivery = {}) {
  if (Array.isArray(materials) && materials.length && (!message || typeof message === 'string' && !message.trim())) message = '请参考补充素材';
  if (typeof message !== 'string' || !message.trim()) throw new HttpError(400, '请输入消息');
  const send = mailboxes.get(id);
  if (!send) throw new HttpError(409, '助手不在对话中，请稍后发送');
  send(message.trim(), materials, options);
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
  let processed = 0, question = '', questionAt = '', last = '';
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
          questionAt = new Date().toISOString();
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
  const batches = new Set<string>();
  let round = new AbortController();
  mailboxes.set(id, (message, materialIds, { batchId, interrupt }) => {
    if (batchId && batches.has(batchId)) return;
    poll();
    const deliver = (paths: string[]) => {
      const delivered = paths.length ? message + '\n本次附件（按选择顺序；请重读 materials/index.json，优先采用校正稿）：' + JSON.stringify(paths) : message;
      const tmp = inbox + crypto.randomUUID();
      try {
        writeFileSync(tmp, JSON.stringify([...messages, delivered]), { flag: 'wx' });
        renameSync(tmp, inbox);
      } finally { rmSync(tmp, { force: true }); }
      messages.push(delivered);
    };
    if (materialIds.length) attach(materialIds, deliver);
    else deliver([]);
    turns.push({ createdAt: questionAt || new Date().toISOString(), message, materialIds, reply: '', question });
    question = '';
    questionAt = '';
    if (batchId) batches.add(batchId);
    report('你：' + message);
    if (interrupt) round.abort();
  });
  emit({ type: 'job', id });
  return {
    turns,
    async run(parent: AbortSignal, run: (prompt: string, signal: AbortSignal) => Promise<{ text: string }>, prompt: string) {
      for (;;) {
        parent.throwIfAborted();
        const signal = AbortSignal.any([parent, round.signal]);
        try {
          signal.throwIfAborted();
          const result = await run(prompt, signal);
          signal.throwIfAborted();
          return result;
        } catch (err) {
          if (parent.aborted || !round.signal.aborted) throw err;
          round = new AbortController();
          // The interrupted process has stopped; keep its working files but not partial deliveries.
          rmSync(join(root, 'out'), { force: true, recursive: true });
          mkdirSync(join(root, 'out'));
          log('已打断，正在按补充要求继续');
          prompt = '原任务被作者打断。读 AGENTS.md、request.json 和最新 materials/index.json，执行 bun studio.mjs inbox。按原始目标和以下问答、补充要求继续本次工作并重新交付：' + JSON.stringify(turns);
        }
      }
    },
    unread: () => messages.slice(Number(read('seen')) || 0),
    close() { clearInterval(timer); mailboxes.delete(id); emit({ type: 'job', id }); poll(); },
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
