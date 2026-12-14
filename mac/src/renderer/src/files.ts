/**
 * 粘贴 / 拖进来的文件变成本机路径（附件都按路径上传）。
 * Finder 里复制或拖进来的文件本来就有路径（`webUtils.getPathForFile`）；截图、网页上复制的图片只有数据，
 * 交给主进程存成临时文件（`clipboard:save`）再用那个路径。
 */
import { bridge, invoke } from "./api";

export async function localPathOf(file: File): Promise<string> {
  const path = bridge.pathForFile(file);
  if (path) return path;
  return invoke<string>("clipboard:save", file.name, file.type, new Uint8Array(await file.arrayBuffer()));
}

/**
 * 粘贴事件里带的文件；没有文件（普通文字）给 null，照常粘贴。有文件就拦下默认的粘贴（不然会把文件名当文字贴进去）。
 */
export function pastedFiles(e: { clipboardData: DataTransfer; preventDefault: () => void }): File[] | null {
  const files = Array.from(e.clipboardData.files);
  if (!files.length) return null;
  e.preventDefault();
  return files;
}
