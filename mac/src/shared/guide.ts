// 给 AI 的使用说明：MCP initialize 的 instructions 字段返回它，MCP 页也展示一份可复制的。

export function aiGuide(cdpUrl: string): string {
  return `薯薯桌面版：管理小红书 / 抖音 / 闲鱼 / 视频号 / 网易小蜜蜂 / 最右 / Threads / 微博 / 今日头条 / 快手 / YouTube 账号的登录态，并以账号身份操作平台。每个账号有自己的浏览器环境（和用户登录时是同一个浏览器）：网页平台（小红书 / 抖音 / 闲鱼 / 视频号 / 微博 / 今日头条 / Threads / 快手 / YouTube）的页面操作在里面跑；网易小蜜蜂 / 最右用本机保存的协议凭据直连。

1. 先 list_accounts 看账号和状态：ok 有效 / expired 已失效 / verify 需验证 / banned 受限 / error 检测出错（不等于失效）/ unchecked 未检测。拿不准就 check_session 现测。
2. 失效（expired）：调 open_login，参数带 platform 和 accountId，让用户在电脑上重新登录（会等用户完成）。需验证（verify）：调 open_account_page，让用户在弹出的页面里完成验证。
3. 平台操作优先用现成工具（xhs_* / douyin_* / xianyu_* / channels_* / xiaomifeng_* / zuiyou_* / threads_* / weibo_* / toutiao_* / wechat_mp_* / kuaishou_* / bilibili_* / youtube_*）。发布、改可见性、删除、下架是写操作：先确认用户意图；测试时用仅自己可见（private），测完删掉。头条发布默认是公开文章（提交后要过审核），只想确认链路就传 draft: true 存草稿。公众号 wechat_mp_publish 默认只存草稿；publish: true 发表时最后要管理员用手机微信扫码验证，先跟用户说好。
4. 现成工具做不到的，自己操作浏览器：
   - browser_acquire_page { accountId, url? } 租一个已登录的页面，返回 cdpUrl（${cdpUrl}）、targetId、pageWebSocketUrl。
   - Playwright：const browser = await chromium.connectOverCDP(cdpUrl)；遍历 browser.contexts() 的 pages()，对每页 context.newCDPSession(page) → send("Target.getTargetInfo")，targetInfo.targetId 相同的就是你的页面。
   - Puppeteer：const browser = await puppeteer.connect({ browserURL: cdpUrl, defaultViewport: null })；在 await browser.pages() 里找 page.target()._targetId === targetId。
   - 直接 CDP：连 pageWebSocketUrl。
   - 只操作自己租的页面：不要新开页面（新开的不在账号环境里）、不要关别的页面；结束时 browser.close() / disconnect() 只断开连接，不会关 App。
   - 想看页面现状：browser_show_page { pageId, visible: true }。用完一定 browser_release_page { pageId }。
5. 同一账号的写操作排队一个一个来，不要并行；不同账号可以并行。
6. 网易小蜜蜂：让用户用 open_login 手机号登录（先 xiaomifeng_send_login_code 发码，再 xiaomifeng_login_code 或让用户在窗口里填码）；也可以 import_cookie 粘贴 state.json。最右：import_cookie 粘贴 zuiyou_account.json，或 open_login 让用户在窗口里粘贴凭据。
7. Cookie / 凭据是敏感数据：get_cookie 只在用户明确要求时用，不要外传。`;
}
