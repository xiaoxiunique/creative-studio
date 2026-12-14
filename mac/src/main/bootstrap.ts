import { app } from "electron";
import { installElectronPorts } from "./shell/install";

// 第一个导入：数据目录跟着应用名走，要在任何模块读 userData（打开数据库）之前定下来
app.setName("shushu-desktop");
// 业务模块只认 ports；必须在 store 等单例模块求值前装好
installElectronPorts();
