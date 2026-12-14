/** App 自己的窗口（工作台、设置）里点了网页链接：交给系统浏览器，不把 App 页面换掉。纯函数，bun 测试直接引入 */
export function opensOutside(url: string, current = ""): boolean {
  if (!/^https?:/i.test(url)) return false;
  // 开发时 App 自己就是 http://localhost:…，同一个地址的跳转不算外链
  try {
    return current === "" || new URL(url).origin !== new URL(current).origin;
  } catch {
    return true;
  }
}

/** 导航去的不是 App 当前这个页面（只换 `#` 后的路由不算）：比如对话里点了相对链接，会把整个窗口换成那个文件 */
export function leavesApp(url: string, current: string): boolean {
  const page = (u: string) => u.split("#")[0];
  return page(url) !== page(current);
}
