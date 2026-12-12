// Procedural audio core: stereo bus + reverb send, sample generators, Schroeder reverb, soft-clip master → 16-bit WAV.
// const { SR, N, L, R, send, rnd, add, gen, svf, master } = mixer({ dur: 15, seed: 7 });
import { writeFileSync } from 'node:fs';

export function mixer({ dur, seed = 1, rev = .25, SR = 44100 }) {
  const N = Math.round(SR * dur); // dur can be a float sum of segment lengths (87.9 → 3876390.0000000005)
  const L = new Float32Array(N), R = new Float32Array(N), send = new Float32Array(N);
  seed = (Math.abs(seed | 0) % 2147483646) || 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1; // deterministic white noise in [-1,1)
  // mix buf in at t0 (s) with equal-power pan; rev = reverb send amount; dst = mono side bus instead of L/R
  function add(t0, buf, gain = 1, pan = 0, r = rev, dst = null) {
    const s0 = Math.floor(t0 * SR), gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
    for (let i = 0; i < buf.length; i++) { const j = s0 + i; if (j < 0 || j >= N) continue;
      if (dst) { dst[j] += buf[i] * gain; continue; } L[j] += buf[i] * gl; R[j] += buf[i] * gr; send[j] += buf[i] * gain * r; }
  }
  // fn(t seconds, u 0..1) → sample
  const gen = (d, fn) => { const n = Math.floor(d * SR), b = new Float32Array(n); for (let i = 0; i < n; i++) b[i] = fn(i / SR, i / n); return b; };
  // state-variable filter stepper: s(x, fc, q) → { lo, bp, hi }
  const svf = () => { let lo = 0, bp = 0; return (x, fc, q = .7) => { const f = 2 * Math.sin(Math.PI * Math.min(fc, SR / 6) / SR); lo += f * bp; const hi = x - lo - q * bp; bp += f * hi; return { lo, bp, hi }; }; };
  function reverb(x, off, fb) {
    const y = new Float32Array(N);
    for (const d of [1557, 1617, 1491, 1422].map(v => v + off)) {
      const b = new Float32Array(d); let k = 0;
      for (let i = 0; i < N; i++) { const o = b[k]; b[k] = x[i] + o * fb; if (++k === d) k = 0; y[i] += o * .25; }
    }
    for (const d of [225, 556]) {
      const b = new Float32Array(d); let k = 0;
      for (let i = 0; i < N; i++) { const o = b[k], v = y[i]; b[k] = v + o * .5; y[i] = o - v * .5; if (++k === d) k = 0; }
    }
    return y;
  }
  // reverb the send bus, tanh soft-clip, normalise to -1 dBFS, fade the tail, write WAV
  function master({ fb = .82, wet = .45, drive = 1.1, fade = .25, out = 'soundtrack.wav' } = {}) {
    let hasSend = false;
    if (wet !== 0) { for (let i = 0; i < N; i++) if (send[i] !== 0) { hasSend = true; break; } }
    const rl = hasSend ? reverb(send, 0, fb) : null;
    const rr = hasSend ? reverb(send, 23, fb) : null;
    let peak = 0;
    for (let i = 0; i < N; i++) {
      L[i] = Math.tanh((L[i] + (rl ? rl[i] * wet : 0)) * drive);
      R[i] = Math.tanh((R[i] + (rr ? rr[i] * wet : 0)) * drive);
      peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    }
    const buf = Buffer.alloc(44 + N * 4), g = peak > 0 ? .89 / peak : 0;
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
    buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(N * 4, 40);
    const clamp16 = v => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
    const fadeN = SR * fade;
    for (let i = 0; i < N; i++) {
      const f = fadeN > 0 && i > N - fadeN ? (N - i) / fadeN : 1;
      buf.writeInt16LE(clamp16(Math.round(L[i] * g * f * 32767)), 44 + i * 4);
      buf.writeInt16LE(clamp16(Math.round(R[i] * g * f * 32767)), 46 + i * 4);
    }
    writeFileSync(out, buf); console.log(`${out} written, peak`, peak.toFixed(2));
  }
  return { SR, N, L, R, send, rnd, add, gen, svf, master };
}
