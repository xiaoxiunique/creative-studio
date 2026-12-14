import type { ConversationTurn, EditNote } from '../types';

const INTERNAL = /临时文件|工作目录|正在操作作品文件|处理音画|读取媒体信息|正在使用工具|正在思考 ·|正在整理 \d+ 份素材|正在检查成片|preview:|\b(?:ffmpeg|ffprobe|studio\.mjs)\b|out\/(?:video\.mp4|shots\.json|edit-notes\.json)/i;

export function assistantReply(text: string) {
  return text.split('\n').filter(line => !INTERNAL.test(line)).join('\n').trim();
}

// Notes are optional. A bad timestamp must not invalidate the movie or link into the source footage.
function note(text: string, at: unknown, duration: number): EditNote {
  return typeof at === 'number' && at >= 0 && at < duration ? { at, text } : { text };
}

export function readEditNotes(raw: string, duration: number): EditNote[] | undefined {
  if (!raw) return;
  let entries: unknown;
  try { entries = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(entries)) return;
  const notes = entries.flatMap(entry => {
    const text = typeof entry?.text === 'string' && entry.text.trim();
    return text && !INTERNAL.test(text) ? [note(text, entry.at, duration)] : [];
  });
  return notes.length ? notes : undefined;
}

const DECISION = /接顺|接上|缩短|剪掉|剪去|剪短|删除|删去|去掉|移除|保留|调高|提高|降低|调低|压低|调亮|调整了|换成|改成|替换|加上|加了|加入|新增|补上|对齐|淡入|淡出|降噪|放大|裁掉|切到|提前|压缩|合并|拉长|重排/;
const PLANNED = /我会|将会|准备|打算|建议|计划|可以|正在|接下来|[?？]|^(你：|等你回复：)/;
const TIMESTAMP = /^(?:在\s*)?(?:成片\s*)?[\[【(（]?(\d+)[:：]([0-5]\d(?:\.\d+)?)[\]】)）]?\s*[-—·:：，,]?\s*/;

export function legacyEditNotes(turns: ConversationTurn[], n: number, duration: number) {
  const notes: EditNote[] = [];
  const seen = new Set<string>();
  for (const turn of turns) {
    if (turn.versionN !== n || turn.discussion) continue;
    for (const source of [turn.reply, ...(turn.steps ?? [])]) {
      if (/^(你：|等你回复：|preview:)/.test(source)) continue;
      for (const sentence of source.split(/[\n。；]/)) {
        const line = sentence.trim().replace(/\*\*/g, '').replace(/^(?:[-*•]|\d+[.、])\s*/, '');
        if (!DECISION.test(line) || PLANNED.test(line) || INTERNAL.test(line)) continue;
        const time = TIMESTAMP.exec(line);
        const text = line.slice(time?.[0].length ?? 0).trim();
        const at = time ? Number(time[1]) * 60 + Number(time[2]) : undefined;
        const key = at + ':' + text;
        if (!text || seen.has(key)) continue;
        seen.add(key);
        notes.push(note(text, at, duration));
      }
    }
  }
  return notes.length ? notes : undefined;
}
