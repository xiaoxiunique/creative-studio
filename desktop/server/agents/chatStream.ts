// 只解码第一个字段；最后半个转义、代理对，以及后面的脚本/制作参数都不外发。
// 找到顶层对象里 "reply" 的值从哪开始：模型不一定把它写在第一个字段。
function replyStart(source: string) {
  const open = /^\s*(?:`{3}(?:json)?\s*)?\{/.exec(source);
  if (!open) return -1;
  let depth = 1, key = '', inString = false, escaped = false, start = 0;
  for (let i = open[0].length; i < source.length; i++) {
    const c = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') {
        inString = false;
        if (depth === 1 && key === '') key = source.slice(start, i);
        else if (depth === 1) key = '';
      }
      continue;
    }
    if (c === '"') {
      if (depth === 1 && key === 'reply' && /:\s*$/.test(source.slice(0, i))) return i + 1;
      inString = true; start = i + 1;
    } else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (c === ',' && depth === 1) key = '';
  }
  return -1;
}

function readReply(source: string) {
  const at = replyStart(source);
  if (at < 0) return;
  const match = /^((?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)/.exec(source.slice(at))!;
  try {
    const text: string = JSON.parse('"' + match[1] + '"');
    return { text: text.replace(/[\uD800-\uDBFF]$/, ''), complete: source[at + match[0].length] === '"' };
  } catch { return; }
}

export function partialReply(source: string) {
  return readReply(source)?.text;
}

export function chatStream(count: number, update: (activity: string, text?: string) => void) {
  let source: string | undefined = '';
  const tool = (name: string) => {
    if (/web|fetch|url/i.test(name)) update('在读链接');
    else if (/write|edit|patch/i.test(name)) update('在写文稿');
    else update(count ? '在看 ' + count + ' 个素材' : '在查阅资料');
  };
  const append = (delta: string) => {
    if (source === undefined || typeof delta !== 'string') return;
    source += delta;
    const reply = readReply(source);
    if (reply?.text) update('在写回复', reply.text);
    // A long script can follow the reply. Never buffer or parse it on every token.
    if (reply?.complete) source = undefined;
  };
  return (line: string) => {
    let e;
    try { e = JSON.parse(line); } catch { return; }
    if (e?.type === 'stream_event' && !e.parent_tool_use_id) {
      const block = e.event;
      if (block?.type === 'message_start') source = '';
      if (block?.type === 'content_block_start' && block.content_block?.type === 'tool_use') tool(block.content_block.name);
      if (block?.delta?.type === 'text_delta') append(block.delta.text);
    } else if (e?.type === 'message_start') source = '';
    else if (e?.type === 'message_update' && e.delta?.kind === 'text') append(e.delta.text);
    else if (e?.type === 'tool_execution_start') tool(e.name);
    else if (e?.type === 'item.started' && /command_execution|web_search|mcp_tool_call|file_change/.test(e.item?.type))
      tool(e.item.tool ?? e.item.type);
  };
}
