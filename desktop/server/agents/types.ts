import type { AgentId } from '../types';

export interface AgentRunOptions {
  images?: string[];
  allowCommands?: boolean;
  cwd: string; prompt: string; model?: string; timeoutMs?: number; onLog?: (line: string) => void;
  signal?: AbortSignal;
}

export type AskOptions = Pick<AgentRunOptions, 'model' | 'timeoutMs' | 'signal' | 'onLog'>;

export interface AgentAdapter {
  id: AgentId;
  /** full argv */
  command(opts: AgentRunOptions): string[];
  /** may modify files under cwd; resolves with the final answer text */
  run(opts: AgentRunOptions): Promise<{ text: string }>;
  /** plain question/answer in a scratch directory */
  ask(prompt: string, opts?: AskOptions): Promise<string>;
}
