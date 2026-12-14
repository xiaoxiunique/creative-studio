/// 闲鱼 IM 页面消息列表的增量识别。注入脚本用 toString() 把它原样嵌进页面，所以必须自包含：不引用外面的任何东西。
/// 消息记成 "in:文字" / "out:文字"。上次看到的列表 prev 的末尾几条，在这次的列表 cur 里从后往前找；
/// 找到了，它后面的就是新消息；找不到（换了会话、列表整个换了）就返回 cur.length，什么都不算新的。
/// 往上翻加载更早的消息、React 重绘，末尾都对得上，所以不会把历史消息当成新的再回一遍。
export function newTailStart(prev: string[], cur: string[]): number {
  for (let k = Math.min(prev.length, 8); k >= 1; k--) {
    const tail = prev.slice(prev.length - k);
    for (let end = cur.length; end >= k; end--) {
      let same = true;
      for (let i = 0; i < k; i++) {
        if (cur[end - k + i] !== tail[i]) { same = false; break; }
      }
      if (same) return end;
    }
  }
  return cur.length;
}
