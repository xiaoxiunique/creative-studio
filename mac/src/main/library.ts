import { readdir } from "node:fs/promises";
import type { LibraryFolder } from "@shared/library";

/** 选择时预览。真正写入前后端还会重新检查一次，避免覆盖刚创建的文件。 */
export async function inspectLibrary(root: string): Promise<LibraryFolder> {
  const files = (await readdir(root, { withFileTypes: true })).filter(f => f.name !== ".DS_Store");
  if (files.some(f => f.name === "projects" && f.isDirectory())) return { root, kind: "existing" };
  return { root, kind: files.length ? "occupied" : "empty" };
}
