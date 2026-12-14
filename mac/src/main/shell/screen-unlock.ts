/// 锁屏自动解锁的系统那一半：Mac 登录密码用 safeStorage 加密（密钥在钥匙串里）存在 userData/screen-unlock.bin，
/// 不进设置、不发给界面；解锁 / 锁屏交给 native/screen-unlock.swift（密码从 stdin 给，命令行里没有）。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { electron } from "./electron";

const passwordFile = () => join(electron().app.getPath("userData"), "screen-unlock.bin");
const helper = () => join(electron().app.getAppPath(), "resources", "bin", "screen-unlock");

export function hasUnlockPassword(): boolean {
  return existsSync(passwordFile());
}

/** 存密码；传 null 删掉（关掉自动解锁） */
export function saveUnlockPassword(password: string | null): void {
  if (password === null || password === "") {
    rmSync(passwordFile(), { force: true });
    return;
  }
  const { safeStorage } = electron();
  if (!safeStorage.isEncryptionAvailable()) throw new Error("钥匙串加密不可用，没存密码");
  writeFileSync(passwordFile(), safeStorage.encryptString(password), { mode: 0o600 });
}

/** 桌面版有没有辅助功能权限；prompt 时弹系统授权框 */
export function accessibilityTrusted(prompt = false): boolean {
  return electron().systemPreferences.isTrustedAccessibilityClient(prompt);
}

function run(args: string[], input?: string): Promise<void> {
  if (!existsSync(helper())) return Promise.reject(new Error("没有解锁助手（bun run build:native）"));
  return new Promise((resolve, reject) => {
    const child = spawn(helper(), args, { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const last = out.trim().split("\n").pop() ?? "";
      if (code === 0) resolve();
      else reject(new Error(last || `解锁助手退出码 ${code}`));
    });
    child.stdin.end(input === undefined ? "" : `${input}\n`);
  });
}

/// 解锁期间不让显示器睡：没人碰的唤醒几秒后显示器就睡，系统随即又锁屏（kLWLockFromDisplayDim），续登录做到一半就被锁回去
let keepAwake: number | null = null;

function allowDisplaySleep() {
  if (keepAwake !== null) electron().powerSaveBlocker.stop(keepAwake);
  keepAwake = null;
}

/** 存着的 Mac 登录密码（合盖不休眠的 sudo 也用它） */
export function unlockPassword(): string {
  if (!hasUnlockPassword()) throw new Error("没存 Mac 登录密码");
  return electron().safeStorage.decryptString(readFileSync(passwordFile()));
}

export async function unlockScreen(): Promise<void> {
  const password = unlockPassword();
  if (keepAwake === null) keepAwake = electron().powerSaveBlocker.start("prevent-display-sleep");
  try {
    await run(["unlock", "--timeout", "20"], password);
  } catch (error) {
    allowDisplaySleep();
    throw error;
  }
}

/// 屏幕锁着没有。Electron 的 powerMonitor 靠启动后收到的锁屏通知判断，锁着屏时启动的就一直当没锁；
/// 有助手就问系统会话（CGSessionScreenIsLocked），没有才退回 Electron
export function screenLocked(): boolean {
  if (!existsSync(helper())) return electron().powerMonitor.getSystemIdleState(60) === "locked";
  return spawnSync(helper(), ["locked"], { stdio: "ignore", timeout: 5000 }).status === 0;
}

export function lockScreen(): Promise<void> {
  allowDisplaySleep();
  return run(["lock"]);
}
