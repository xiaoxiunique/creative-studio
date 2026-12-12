import { randomUUID } from 'node:crypto';
import { BrowserWindow, WebContentsView } from 'electron';
import { LOGIN_URL, SESSION_COOKIES, SESSION_COOKIE_DOMAINS, cookies, importCookies, loadPage, newPartition, clearPartition, flushCookies, preparePartition } from './ports';
import { identifyXhs } from './platforms/xhs';
import { identifyDouyin } from './platforms/douyin';
import { inspectChannels } from './platforms/channels';
import { identifyWeibo } from './platforms/weibo';
import { identifyKuaishou } from './platforms/kuaishou';
import { identifyBilibili } from './platforms/bilibili';
import { errorMessage, isPlatformError, sleep, type AccountRef, type PlatformId, type Profile } from './types';

/// 登录窗口：独立窗口，上半是工具栏（网页登录 / 粘贴 Cookie / 微信快捷登录），下半是账号自己的分区
/// 加载平台登录页。每 2 秒看一次登录态；认出账号后关窗并把 profile + partition 交给 Bun 服务入库。
/// 参考薯薯 desktop 的 login.ts，但没有移植微信授权自动确认助手（native/wechat-auth-clicker）；
/// 点「微信快捷登录」后需要用户自己在电脑微信里点「允许」。

export interface LoginResult { profile: Profile; partition: string }

type Phase = 'web' | 'saving' | 'failed';

interface Session {
  id: string; platform: PlatformId; partition: string; fresh: boolean;
  window: BrowserWindow; view: WebContentsView;
  phase: Phase; message: string | null;
  finished: boolean; checking: boolean; poll: NodeJS.Timeout; navigatedCreator?: boolean;
  resolve(value: LoginResult | null): void;
  relogin?: AccountRef | null;
}

const sessions = new Map<string, Session>();
let toolbarToken = '';
let toolbarOrigin = '';

export function setLoginToolbar(origin: string, token: string) { toolbarOrigin = origin; toolbarToken = token; }

function toolbarHtml(session: Session, token: string): string {
  const label = {
    xiaohongshu: '小红书', douyin: '抖音', channels: '视频号', kuaishou: '快手', weibo: '微博', bilibili: '哔哩哔哩',
  }[session.platform];
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    :root{color-scheme:light}
    *{box-sizing:border-box;margin:0}
    body{font:13px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#1d1d1f;background:#f6f6f5;
      display:flex;flex-direction:column;height:100vh}
    header{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid #e5e5e7}
    header b{font-size:14px}
    .state{color:#6e6e73;font-size:12px;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    button{font:inherit;border:0;border-radius:8px;padding:7px 12px;background:#1d1d1f;color:#fff;cursor:pointer}
    button.ghost{background:transparent;color:#1d1d1f;box-shadow:inset 0 0 0 1px #d9d9dc}
    .tabs{display:flex;gap:6px;padding:8px 16px;border-bottom:1px solid #e5e5e7;background:#fbfbfa}
    .tabs button{padding:5px 10px;border-radius:7px;background:transparent;color:#6e6e73;font-size:12px}
    .tabs button.on{background:#fff;color:#1d1d1f;box-shadow:0 0 0 1px #e5e5e7}
    .pane{display:none;padding:10px 16px;gap:8px;align-items:flex-start;border-bottom:1px solid #e5e5e7;background:#fbfbfa}
    .pane.on{display:flex}
    textarea{flex:1;height:46px;resize:none;border:1px solid #e0e0e3;border-radius:8px;padding:8px 10px;font:12px ui-monospace,monospace}
    p{color:#6e6e73;font-size:12px;line-height:1.5;padding:8px 16px}
  </style></head><body>
    <header><b>登录${label}</b><span class="state" id="state">${session.relogin ? '重新登录会沿用这个账号的浏览器环境' : '登录成功后窗口会自动关闭'}</span>
      <button class="ghost" id="wechat">微信快捷登录</button>
      <button class="ghost" onclick="window.close()">取消</button></header>
    <div class="tabs"><button class="on" data-tab="web">网页登录</button><button data-tab="paste">粘贴 Cookie</button></div>
    <p id="hint">在下方网页里登录。视频号、快手、微博支持微信扫码；电脑微信开着时也可以点「微信快捷登录」，再在微信里点「允许」。</p>
    <div class="pane" id="pane-paste"><textarea id="cookies" placeholder="name=value; name2=value2，或浏览器扩展导出的 JSON 数组"></textarea><button id="import">导入</button></div>
    <script>
      const sid = ${JSON.stringify(session.id)};
      const token = ${JSON.stringify(token)};
      const base = ${JSON.stringify(toolbarOrigin)};
      const url = (p) => base + p + '?session=' + encodeURIComponent(sid) + '&token=' + encodeURIComponent(token);
      const tabs = document.querySelectorAll('[data-tab]'); const pane = document.getElementById('pane-paste');
      tabs.forEach(t => t.onclick = () => {
        tabs.forEach(x => x.classList.toggle('on', x === t));
        pane.classList.toggle('on', t.dataset.tab === 'paste');
      });
      document.getElementById('wechat').onclick = async () => {
        const r = await fetch(url('/login/wechat'), { method: 'POST' });
        const d = await r.json().catch(() => ({}));
        if (d.error) document.getElementById('state').textContent = d.error;
      };
      document.getElementById('import').onclick = async () => {
        const text = document.getElementById('cookies').value;
        const r = await fetch(url('/login/paste'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
        const d = await r.json().catch(() => ({}));
        document.getElementById('state').textContent = d.error || d.message || '已导入';
      };
      async function tick() {
        try {
          const r = await fetch(url('/login/state'));
          if (!r.ok) return;
          const d = await r.json();
          if (d.message) document.getElementById('state').textContent = d.message;
        } catch (_) {}
      }
      setInterval(tick, 1200);
    </script>
  </body></html>`;
}

export function presentLogin(platform: PlatformId, relogin: AccountRef | null | undefined): Promise<LoginResult | null> {
  const partition = relogin?.partition ?? newPartition();
  preparePartition(partition);
  const window = new BrowserWindow({
    width: 1180, height: 860, title: relogin ? `重新登录 · ${relogin.nickname}` : '添加账号',
    titleBarStyle: 'hiddenInset', backgroundColor: '#f6f6f5',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true } });
  window.contentView.addChildView(view);
  const layout = () => {
    const { width, height } = window.getContentBounds();
    view.setBounds({ x: 0, y: 124, width, height: Math.max(0, height - 124) });
  };
  window.on('resize', layout);
  const id = randomUUID();
  let resolve!: (value: LoginResult | null) => void;
  const result = new Promise<LoginResult | null>(r => { resolve = r; });
  const session: Session = {
    id, platform, partition, fresh: !relogin, window, view, phase: 'web', message: null,
    finished: false, checking: false, relogin, resolve,
    poll: setInterval(() => void checkLogin(session), 2_000),
  };
  sessions.set(id, session);
  const token = toolbarToken || '';
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(toolbarHtml(session, token))}`);
  layout();
  void view.webContents.loadURL(LOGIN_URL[platform]).catch(() => {});
  window.on('closed', () => {
    clearInterval(session.poll);
    sessions.delete(id);
    view.webContents.close();
    if (session.fresh && !session.finished) void clearPartition(partition);
    resolve(null);
  });
  setTimeout(() => { if (sessions.has(id) && !session.finished) window.close(); }, 10 * 60_000);
  return result;
}

function setState(session: Session, phase: Phase, message: string | null) {
  session.phase = phase;
  session.message = message;
}

export async function loginState(id: string) {
  const session = sessions.get(id);
  if (!session) return { open: false };
  return {
    open: true, phase: session.phase, message: session.message,
    url: session.view.webContents.getURL(),
  };
}

export async function pasteLogin(id: string, text: string) {
  const session = sessions.get(id);
  if (!session) return { error: '登录窗口已关闭' };
  const count = await importCookies(session.partition, session.platform, text);
  if (!count) return { error: '没有解析出 Cookie，格式应为 name=value; name2=value2，或浏览器扩展导出的 JSON 数组' };
  setState(session, 'web', `已导入 ${count} 条 Cookie，正在识别账号…`);
  await session.view.webContents.loadURL(LOGIN_URL[session.platform]).catch(() => {});
  return { message: `已导入 ${count} 条 Cookie，正在识别账号…` };
}

const wechatFrameOf = (session: Session) =>
  session.view.webContents.mainFrame.framesInSubtree.find(f => f.url.startsWith('https://open.weixin.qq.com/'));

export async function wechatLogin(id: string) {
  const session = sessions.get(id);
  if (!session) return { error: '登录窗口已关闭' };
  let frame = wechatFrameOf(session);
  if (!frame) {
    // 微博、视频号等登录页要先点页面上的「微信登录」，才会跳到微信登录框。
    await session.view.webContents.executeJavaScript(`(() => {
      const shown = (e) => e && e.offsetParent;
      const items = [...document.querySelectorAll('a,button,span,div,p,img')];
      const text = items.find(e => shown(e) && /^(微信快捷登录|微信登录)$/.test((e.textContent || '').trim()));
      const icon = items.find(e => shown(e) && /wechat/i.test(e.getAttribute('src') || ''))?.parentElement;
      (text || icon)?.click();
      return Boolean(text || icon);
    })()`).catch(() => false);
    for (let i = 0; i < 12 && !frame; i++) { await sleep(600); frame = wechatFrameOf(session); }
  }
  if (!frame) return { error: '网页里还没有出现微信登录框，请在网页里点「微信登录」，或直接扫码' };
  const clicked = await frame.executeJavaScript(
    `(() => { const b = [...document.querySelectorAll('.js_quick_login_btn')].find(x => x.offsetParent); if (b) b.click(); return Boolean(b); })()`,
  ).catch(() => false);
  return clicked ? { message: '已点微信快捷登录，请在电脑微信里点「允许」' } : { error: '登录框里没有「微信快捷登录」，请用网页扫码' };
}

async function hasSessionCookie(session: Session): Promise<boolean> {
  const domains = SESSION_COOKIE_DOMAINS[session.platform] ?? [LOOP_DOMAIN[session.platform]];
  for (const domain of domains) {
    const list = await cookies(session.partition, domain);
    if (list.some(c => SESSION_COOKIES[session.platform].includes(c.name) && c.value)) return true;
  }
  return false;
}

const LOOP_DOMAIN: Record<PlatformId, string> = {
  xiaohongshu: 'xiaohongshu.com', douyin: 'douyin.com', channels: 'weixin.qq.com',
  kuaishou: 'kuaishou.com', weibo: 'weibo.com', bilibili: 'bilibili.com',
};

async function checkLogin(session: Session) {
  if (session.finished || session.checking) return;
  session.checking = true;
  try {
    // 快手从主站微信登录回来，先去创作者中心种上它自己的 Cookie。
    if (session.platform === 'kuaishou' && !session.navigatedCreator
      && /^https:\/\/(www|live)\.kuaishou\.com\//.test(session.view.webContents.getURL())
      && !session.view.webContents.getURL().includes('/thirdPart')) {
      session.navigatedCreator = true;
      await session.view.webContents.loadURL('https://cp.kuaishou.com/').catch(() => {});
      return;
    }
    let profile: Profile | null = null;
    switch (session.platform) {
      case 'channels': {
        const state = await inspectChannels(session.view.webContents, session.partition);
        if (state.kind === 'signedIn') profile = state.profile;
        break;
      }
      case 'xiaohongshu':
        profile = await identifyXhs(session.view.webContents);
        break;
      case 'douyin':
        profile = await identifyDouyin(session.view.webContents);
        break;
      case 'weibo':
        if (await hasSessionCookie(session)) profile = await identifyWeibo(session.partition);
        break;
      case 'kuaishou':
        if (await hasSessionCookie(session)) profile = await identifyKuaishou(session.partition);
        break;
      case 'bilibili':
        if (await hasSessionCookie(session)) profile = await identifyBilibili(session.partition);
        break;
    }
    if (!profile) return;
    const relogin = session.relogin;
    if (relogin) {
      const same = session.platform === 'channels'
        ? (relogin.handle && profile.handle ? relogin.handle === profile.handle : relogin.nickname === profile.nickname)
        : relogin.uid === profile.uid;
      if (!same) {
        setState(session, 'failed', `登录的是「${profile.nickname}」，不是要重新登录的「${relogin.nickname}」，请换账号扫码`);
        return;
      }
    }
    session.finished = true;
    clearInterval(session.poll);
    setState(session, 'saving', `已识别「${profile.nickname}」，正在保存…`);
    await flushCookies(session.partition);
    session.resolve({ profile, partition: session.partition });
    session.window.close();
  } catch (error) {
    if (isPlatformError(error) && error.kind === 'loginRequired') return;
    // 页面还在加载 / 网络抖动：下一轮再试，不把登录窗口判失败
    session.message = errorMessage(error);
  } finally {
    session.checking = false;
  }
}
