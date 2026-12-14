// 只解码第一个字段；最后半个转义、代理对，以及后面的脚本/制作参数都不外发。
function readReply(source: string) {
  const match = /^\s*(?:`{3}(?:json)?\s*)?\{\s*"reply"\s*:\s*"((?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)/.exec(source);
  if (!match) return;
  try {
    const text: string = JSON.parse('"' + match[1] + '"');
    return { text: text.replace(/[\uD800-\uDBFF]$/, ''), complete: source[match[0].length] === '"' };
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
