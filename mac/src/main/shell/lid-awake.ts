/// 合盖不休眠的系统那一半：读 / 改 pmset 的 disablesleep。改要管理员权限，用存着的 Mac 登录密码走 sudo（密码从 stdin 给）。
import { execFile, spawn } from "node:child_process";
import type { SleepControl } from "../lidAwake";
import { electron } from "./electron";
import { unlockPassword } from "./screen-unlock";

export const sleepControl: SleepControl = {
  onBattery: () => electron().powerMonitor.isOnBatteryPower(),
  sleepDisabled: () => new Promise((resolve, reject) => {
    execFile("/usr/bin/pmset", ["-g"], (error, stdout) => (error ? reject(error) : resolve(/SleepDisabled\s+1/.test(stdout))));
  }),
  setSleepDisabled: (on) => new Promise((resolve, reject) => {
    const password = unlockPassword();
    const child = spawn("/usr/bin/sudo", ["-S", "-p", "", "/usr/bin/pmset", "-a", "disablesleep", on ? "1" : "0"], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `pmset 退出码 ${code}`))));
    child.stdin.end(`${password}\n`);
  }),
};
