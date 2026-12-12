import { CliAdapter } from './run';
import type { AgentRunOptions } from './types';

export class CodexAdapter extends CliAdapter {
  id = 'codex' as const;
  constructor(bin = ['codex']) { super(bin); }
  protected args(o: AgentRunOptions) {
    return ['exec', '--json', '-s', 'workspace-write', '--skip-git-repo-check', '-C', o.cwd,
      ...(o.model ? ['-m', o.model] : []), ...(o.images ?? []).flatMap(file => ['--image', file]), o.prompt];
  }
  protected finalText(events: any[]) {
    return events.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').at(-1)?.item.text;
  }
}
