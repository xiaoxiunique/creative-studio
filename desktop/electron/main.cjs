const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn, execFile } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const root = join(__dirname, '..');
const port = Number(process.env.SHIZHEN_PORT || 4410);
const origin = 'http://127.0.0.1:' + port;
const home = process.env.SHIZHEN_HOME || join(app.getPath('appData'), 'Shizhen');
// Different ports for different SHIZHEN_PORT instances; 4410 → 9235, 4420 → 9245.
const cdpPort = Number(process.env.SHIZHEN_CDP_PORT || port + 4825);
let child, window, token, accounts;

// Browser partitions live beside the SQLite data so the whole folder can be backed up or imported.
app.setPath('userData', home);
// Playwright (publish adapters) attaches to this Chromium over CDP. Loopback only.
app.commandLine.appendSwitch('remote-debugging-port', String(cdpPort));

async function healthy() {
  const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1200), redirect: 'error' })
    .catch(err => {
      if (err.cause?.code === 'ECONNREFUSED') return null;
      throw err;
    });
  if (!response) return false;
  if ((await response.json().catch(() => null))?.name !== 'shizhen') throw new Error('本机端口 ' + port + ' 已被其他程序占用。');
  return true;
}

async function connect() {
  const running = await healthy();
  // 恢复队列中的分享链接可能立即需要已登录分区，先启动本机账号服务。
  const { startHost } = require('./dist/accounts.cjs');
  const shushuHome = process.env.SHUSHU_HOME || join(app.getPath('appData'), 'shushu-desktop');
  accounts = startHost({
    home, resources: join(__dirname, 'resources'), cdpPort, shushuHome,
    loginPreload: join(__dirname, 'accounts', 'login-preload.cjs'),
  });
  if (!running) {
    child = spawn('bun', ['run', 'server/index.ts'], {
      cwd: root, env: { ...process.env, SHIZHEN_HOME: home, SHIZHEN_PORT: String(port) }, stdio: 'inherit',
    });
    let failure;
    child.once('error', e => { failure = e; });
    for (let i = 0; ; i++) {
      await sleep(120);
      if (failure) throw failure;
      if (child.exitCode !== null || i >= 60) throw new Error('本机服务没有启动，请检查 Bun 和端口 ' + port);
      if (await healthy()) break;
    }
  }
  const mismatch = '端口 ' + port + ' 上的拾帧服务使用了其他数据目录或旧接口。请先退出旧服务，或指定 SHIZHEN_PORT 再启动。';
  try { token = readFileSync(join(home, 'token'), 'utf8').trim(); } catch { throw new Error(mismatch); }
  const jobs = await fetch(origin + '/api/jobs', { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' });
  if (!jobs.ok) throw new Error(mismatch);
}

function openWindow() {
  if (window) {
    if (window.isMinimized()) window.restore();
    window.show();
    return window.focus();
  }
  window = new BrowserWindow({
    title: '拾帧', width: 1440, height: 900, minWidth: 1024, minHeight: 680,
    titleBarStyle: 'hiddenInset', backgroundColor: '#fbfbfa',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.on('closed', () => { window = null; });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  return window.loadURL(origin + '/');
}

ipcMain.handle('shizhen:recent-changes', async event => {
  if (event.senderFrame !== window?.webContents.mainFrame || new URL(event.senderFrame.url).origin !== origin) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: '选择 Git 项目，只读取最近 8 条提交标题', properties: ['openDirectory'],
  });
  if (canceled) return;
  return new Promise(resolve => {
    execFile('/usr/bin/git', ['--no-pager', 'log', '--no-show-signature', '--no-merges', '-8', '--format=%s'],
      { cwd: filePaths[0], timeout: 6000 }, (error, stdout) => resolve(error ? '' : stdout.trim()));
  });
});

ipcMain.on('shizhen:debug', event => { event.returnValue = !app.isPackaged; });
ipcMain.on('shizhen:token', event => {
  const frame = event.senderFrame;
  event.returnValue = frame && frame === window?.webContents.mainFrame && new URL(frame.url).origin === origin ? token : '';
});

app.setName('拾帧');
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.dock.setIcon(join(__dirname, 'resources', 'icon.png'));
    await connect();
    app.on('second-instance', openWindow);
    app.on('activate', openWindow);
    await openWindow();
  }).catch(e => {
    dialog.showErrorBox('拾帧启动失败', e.message);
    app.quit();
  });
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
let stopping = false;
app.on('before-quit', event => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return accounts?.close();
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  child.once('exit', () => app.quit());
  child.kill('SIGTERM');
});
