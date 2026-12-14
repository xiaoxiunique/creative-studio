/** 标题里不放文件路径和链接；全是路径时保留原文。 */
export function withoutPaths(text: string) {
  const rest = text.replace(/https?:\/\/\S+|(?:^|(?<=\s))(?:~|\/)\S*/g, ' ').replace(/\s+/g, ' ').trim();
  return rest || text.trim();
}
