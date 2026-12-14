/// 系统端口：应用路径、版本、通知、屏幕工作区和锁屏。
/// 业务代码不读 electron 的 app / Notification / screen。

export interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 锁屏：查、自动解开、锁回去（解锁的用法见 main/screenUnlock） */
export interface ScreenControl {
  /** 屏幕锁着（这时没法替人点鼠标） */
  screenLocked(): boolean;
  /** 存了 Mac 登录密码，锁屏能自动解开 */
  canUnlockScreen(): boolean;
  /** 解不开（没权限、密码不对、锁屏界面变了）就抛出原因 */
  unlockScreen(): Promise<void>;
  lockScreen(): Promise<void>;
}

export interface SystemPort extends ScreenControl {
  userDataPath(): string;
  appPath(): string;
  appVersion(): string;
  /** 系统不支持通知时由实现静默忽略 */
  notify(title: string, body: string): void;
  workArea(): WorkArea;
  /** 屏幕解锁时回调 */
  onUnlock(listener: () => void): void;
}
