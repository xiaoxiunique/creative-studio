import { CliAdapter } from './run';
import type { AgentRunOptions } from './types';

export class ClaudeAdapter extends CliAdapter {
  id = 'claude' as const;
  constructor(bin = ['claude']) { super(bin); }
  protected args(o: AgentRunOptions) {
    return ['-p', o.prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
      '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', 'Read,Write,Edit,Bash,Glob,Grep',
      ...(o.onLog && !o.allowCommands ? ['--include-partial-messages'] : []),
      ...(o.model ? ['--model', o.model] : []),
      ...(o.allowCommands ? ['--allowedTools', 'Bash(bun:*)', 'Bash(ls:*)', 'Bash(ffprobe:*)', 'Bash(ffmpeg:*)', 'Bash(mlx_whisper:*)', 'Bash(say:*)', 'Bash(uvx edge-tts:*)', 'Bash(swift:*)', 'Bash(magick:*)'] : [])];
  }
  protected finalText(events: any[]) {
    return events.filter((e) => e.type === 'result').at(-1)?.result;
  }
}
