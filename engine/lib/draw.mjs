// Small canvas helpers shared by projects.

// letter-spaced fillText (canvas has no tracking control)
export function spaced(ctx, s, x, y, sp, align = 'center') {
  const ws = [...s].map(ch => ctx.measureText(ch).width), tot = ws.reduce((a, b) => a + b, 0) + sp * (ws.length - 1);
  let cx = align === 'center' ? x - tot / 2 : align === 'right' ? x - tot : x;
  const ta = ctx.textAlign;
  ctx.textAlign = 'left';
  try {
    [...s].forEach((ch, i) => { ctx.fillText(ch, cx, y); cx += ws[i] + sp; });
  } finally {
    ctx.textAlign = ta;
  }
}
