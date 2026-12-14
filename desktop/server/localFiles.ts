// 创作助手读作者本机文件的只读工具：列目录、读文本、全文搜索、看提交记录。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'target', 'dist', 'build', '.next', '.cache', 'DerivedData', '.venv', '__pycache__', 'Pods']);
const PAGE = 20000;

export function expand(path: string) {
  return resolve(path.replace(/^~(?=$|\/)/, homedir()));
}

/** 按层级列出目录，跳过依赖和构建产物；条目太多时截断并注明。 */
export function listDir(path: string, depth = 2) {
  const root = expand(path);
  const lines: string[] = [];
  const walk = (dir: string, level: number) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch (e) { lines.push(`（读不了 ${relative(root, dir) || '.'}：${(e as Error).message}）`); return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (lines.length >= 400) return;
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const full = join(dir, e.name);
      const rel = relative(root, full);
      if (e.isDirectory()) {
        if (SKIP.has(e.name)) continue;
        lines.push(rel + '/');
        if (level < depth) walk(full, level + 1);
      } else lines.push(rel);
    }
  };
  walk(root, 1);
  if (lines.length >= 400) lines.push('（条目太多，只列了前 400 个；可以列更深的子目录）');
  return lines.join('\n');
}

/** 读文本文件的一页；remaining 是这一页之后还没读的字数。 */
export function readFile(path: string, offset = 0) {
  const full = expand(path);
  const size = statSync(full).size;
  if (size > 5_000_000) return { text: '', remaining: 0, note: '文件太大，不是普通文本，换个文件或用搜索' };
  const content = readFileSync(full, 'utf8');
  if (content.includes('\0')) return { text: '', remaining: 0, note: '这是二进制文件，读不了文字' };
  const text = content.slice(offset, offset + PAGE);
  return { text, remaining: Math.max(0, content.length - offset - text.length) };
}

/** 用 ripgrep 在目录里找关键词，返回「文件:行号: 内容」。 */
export async function searchText(query: string, path: string) {
  const root = expand(path);
  const proc = Bun.spawn(['rg', '--line-number', '--no-heading', '--max-count', '5', '--max-columns', '200', '--fixed-strings',
    ...[...SKIP].flatMap(d => ['--glob', '!' + d]), query, root], { stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  const lines = out.split('\n').filter(Boolean).map(l => l.startsWith(root) ? l.slice(root.length + 1) : l);
  if (!lines.length) return '没有找到';
  return lines.slice(0, 80).join('\n') + (lines.length > 80 ? `\n（共 ${lines.length} 处，只列前 80 处）` : '');
}

/** 仓库最近的提交：时间、作者、标题，以及改了哪些文件。 */
export async function gitLog(path: string, count = 30) {
  const proc = Bun.spawn(['git', '-C', expand(path), 'log', `-${count}`, '--date=short', '--pretty=format:%ad %s', '--stat=120,10'],
    { stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = [await new Response(proc.stdout).text(), await new Response(proc.stderr).text()];
  await proc.exited;
  if (proc.exitCode) return /not a git repository/i.test(err) ? '这个目录不是 git 仓库' : err.trim();
  return out.slice(0, PAGE);
}
