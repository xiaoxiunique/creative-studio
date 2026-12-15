/** 列表右侧按行居中，靠近窗口上下沿时向内收，横竖封面都完整显示。 */
export function coverPreviewRect(row: { right: number; top: number; height: number }, ratio: number, viewportHeight: number) {
  const height = Math.min(400, viewportHeight * 0.6, 320 / ratio);
  const top = Math.max(16, Math.min(row.top + (row.height - height) / 2, viewportHeight - height - 16));
  return { left: row.right + 24, top, width: height * ratio, height };
}
