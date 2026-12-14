import { installPorts } from "../../ports";
import { electronPagePort } from "./page-port";
import { electronPartitionPort } from "./partition-port";
import { electronSystemPort } from "./system-port";

export function installElectronPorts(): void {
  installPorts({ page: electronPagePort, partition: electronPartitionPort, system: electronSystemPort });
}
