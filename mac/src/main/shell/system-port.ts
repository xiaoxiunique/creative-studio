import type { SystemPort, WorkArea } from "../../ports";
import { electron } from "./electron";
import { hasUnlockPassword, lockScreen, screenLocked, unlockScreen } from "./screen-unlock";

export const electronSystemPort: SystemPort = {
  userDataPath: () => electron().app.getPath("userData"),
  appPath: () => electron().app.getAppPath(),
  appVersion: () => electron().app.getVersion(),
  notify(title, body) {
    const { Notification } = electron();
    if (Notification.isSupported()) new Notification({ title, body }).show();
  },
  workArea(): WorkArea {
    const area = electron().screen.getPrimaryDisplay().workArea;
    return { x: area.x, y: area.y, width: area.width, height: area.height };
  },
  screenLocked,
  onUnlock(listener) {
    electron().powerMonitor.on("unlock-screen", listener);
  },
  canUnlockScreen: hasUnlockPassword,
  unlockScreen,
  lockScreen,
};
