const FAIL = 'Agent 没有返回可解析的 JSON';

/** Last ```json block wins; otherwise the last balanced {...} in the text. */
export function extractJson<T = unknown>(text: string): T {
  const fences = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)];
  if (fences.length) {
    try { return JSON.parse(fences[fences.length - 1][1]); } catch { /* fall through */ }
  }
  const candidates: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    const end = balancedEnd(text, i);
    if (end > 0) { candidates.push(text.slice(i, end + 1)); i = end; }
  }
  for (const c of candidates.reverse()) {
    try { return JSON.parse(c); } catch { /* try earlier */ }
  }
  throw new Error(FAIL);
}

function balancedEnd(s: string, start: number): number {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}
