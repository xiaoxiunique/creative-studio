// 聊天直连 OpenAI 兼容接口（DeepSeek 等）：不起子进程，首字只等模型本身。
// 配置放在 desktop/.env.local（不进版本库）：SHIZHEN_LLM_BASE_URL / SHIZHEN_LLM_API_KEY / SHIZHEN_LLM_MODEL。
import type { AgentAdapter, AskOptions } from './types';

const SYSTEM = '你是拾帧的创作搭档，陪作者把随手记下的想法和素材变成视频。说话简短、自然、具体。'
  + '每条用户消息里会给出这一轮的规则和项目上下文，严格按其中要求的格式输出。';

export function directConfigured() {
  return !!process.env.SHIZHEN_LLM_API_KEY;
}

export function directAgent(env = process.env): AgentAdapter {
  const base = (env.SHIZHEN_LLM_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
  const model = env.SHIZHEN_LLM_MODEL || 'deepseek-flash';
  return {
    id: 'bp',
    command: () => ['POST', base + '/chat/completions'],
    run: () => Promise.reject(Error('直连只用于聊天')),
    async ask(prompt: string, opts: AskOptions = {}) {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? 150_000);
      const res = await fetch(base + '/chat/completions', {
        method: 'POST', signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
        headers: { Authorization: 'Bearer ' + env.SHIZHEN_LLM_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: true, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }] }),
      });
      if (!res.ok || !res.body) throw Error(`模型接口返回 ${res.status}`);
      // 按 bp 的事件格式转给 chatStream，流式解析不用另写一套。
      opts.onLog?.(JSON.stringify({ type: 'message_start' }));
      const decoder = new TextDecoder();
      let buffer = '', text = '';
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let at;
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (!line.startsWith('data:') || line === 'data: [DONE]') continue;
          let delta: string | undefined;
          try { delta = JSON.parse(line.slice(5)).choices?.[0]?.delta?.content; } catch { continue; }
          if (!delta) continue;
          text += delta;
          opts.onLog?.(JSON.stringify({ type: 'message_update', delta: { kind: 'text', text: delta } }));
        }
      }
      return text;
    },
  };
}
