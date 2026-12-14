/// 合盖不休眠：设置开着又插着电就禁止系统休眠（pmset disablesleep 1），合着盖子也能按时续登录；拔了电恢复，免得耗光电池。
/// 系统有时会自己改回可休眠，所以定时、插拔电时都对一遍。没开开关时只改回自己设过的，别人设的不碰。
/// 纯逻辑，系统那边的事走 SleepControl（实现见 shell/lid-awake）。

export interface SleepControl {
  onBattery(): boolean;
  sleepDisabled(): Promise<boolean>;
  setSleepDisabled(on: boolean): Promise<void>;
}

export class LidAwake {
  private ours = false;

  constructor(private readonly control: SleepControl) {}

  async sync(enabled: boolean): Promise<void> {
    if (!enabled && !this.ours) return;
    const want = enabled && !this.control.onBattery();
    if ((await this.control.sleepDisabled()) !== want) await this.control.setSleepDisabled(want);
    this.ours = want;
  }
}
