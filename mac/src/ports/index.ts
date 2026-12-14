import type { PagePort } from "./page";
import type { PartitionPort } from "./partition";
import type { SystemPort } from "./system";

export type * from "./page";
export type * from "./partition";
export type * from "./system";
export { asPageHandle } from "./page";

export interface Ports {
  page: PagePort;
  partition: PartitionPort;
  system: SystemPort;
}

let installed: Ports | null = null;

/** 主进程 / 测试启动时先装好实现；业务模块不自己挑实现。 */
export function installPorts(next: Ports): void {
  installed = next;
}

export function ports(): Ports {
  if (!installed) throw new Error("ports 还没安装：主进程应在 bootstrap 里调用 installElectronPorts()，测试应在 setup 里调用 installFakePorts()");
  return installed;
}
