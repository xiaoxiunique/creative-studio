import { rmSync } from 'node:fs';

// Only called in the voice worker. macOS say can stall after a partial AIFF write.
export function sayLine(command: string[], audio: string, timeout = 30_000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    rmSync(audio, { force: true });
    const result = Bun.spawnSync([...command, '-o', audio], { timeout, killSignal: 'SIGKILL' });
    if (result.success) return;
    if (result.signalCode !== 'SIGKILL') throw new Error(result.stderr.toString().trim() || 'Mac 配音失败');
  }
  throw new Error('Mac 配音超时，重试后仍未完成');
}
