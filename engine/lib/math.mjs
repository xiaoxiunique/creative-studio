// Shared math + easing. Easings expect u in [0,1] and do not clamp — wrap the input in inv() when needed.
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const inv = (a, b, t) => (a === b ? (t >= b ? 1 : 0) : clamp((t - a) / (b - a)));
export const eOutExpo = t => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
export const eInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const eIn = t => t * t * t;
export const eOutCubic = t => 1 - Math.pow(1 - t, 3);
// mulberry32: seeded PRNG in [0,1) — layouts must be reproducible frame to frame
export function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
