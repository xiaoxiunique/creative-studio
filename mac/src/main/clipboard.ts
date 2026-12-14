/**
 * 剪贴板和右键菜单。
 * - `clipboard:save`：粘贴进来的图片（截图、网页上复制的）只有数据没有文件，存成临时文件，后面和拖进来的文件一样按路径上传。
 *   （Finder 里复制的文件不用这个：粘贴事件里就是带路径的文件，`webUtils.getPathForFile` 拿得到。）
 * - 每个窗口的右键菜单：选中文字可复制，输入框里剪切 / 复制 / 粘贴 / 全选（Electron 自己不给右键菜单）。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, ipcMain, Menu, webContents, type MenuItemConstructorOptions, type WebContents } from "electron";
import { pasteFileName } from "./pasteName";

const PASTE_DIR = join(tmpdir(), "shizhen-paste");

export function registerClipboard() {
  ipcMain.handle("clipboard:save", async (_event, name: string, type: string, bytes: Uint8Array) => {
    await mkdir(PASTE_DIR, { recursive: true });
    const path = join(PASTE_DIR, pasteFileName(name, type));
    await writeFile(path, bytes);
    return path;
  });
  // 已经开着的窗口（注册前就建好的主窗口）和以后新开的都要
  webContents.getAllWebContents().forEach(withEditMenu);
  app.on("web-contents-created", (_event, contents) => withEditMenu(contents));
}

function withEditMenu(contents: WebContents) {
  contents.on("context-menu", (_e, params) => {
    const { editFlags, isEditable, selectionText } = params;
    const items: MenuItemConstructorOptions[] = isEditable
      ? [
        { role: "cut", label: "剪切", enabled: editFlags.canCut },
        { role: "copy", label: "复制", enabled: editFlags.canCopy },
        { role: "paste", label: "粘贴", enabled: editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", label: "全选", enabled: editFlags.canSelectAll },
      ]
      : selectionText.trim()
        ? [{ role: "copy", label: "复制" }]
        : [];
    // 页面自己有右键菜单的地方（创作舞台的片段）它会先 preventDefault，这里就不出
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}
