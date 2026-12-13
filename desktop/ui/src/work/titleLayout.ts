export function titleLayout(width: number, height: number, title: string) {
  const chars = [...title];
  const left = Math.round(width * .06);
  const usable = width - left * 2;
  const max = Math.round(Math.min(width, height) * .08);
  const split = chars.length > Math.floor(usable / max) ? Math.ceil(chars.length / 2) : 0;
  const lines = [chars.slice(0, split).join(''), chars.slice(split).join('')].filter(Boolean);
  return { left, width: usable, lines, bottom: height - Math.round(height * .1),
    size: Math.min(max, Math.floor(usable / (split || chars.length))) };
}
