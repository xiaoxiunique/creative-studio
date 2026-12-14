import { stopReply } from '../../replyQueue';
import { withChatMedia } from '../../media/chatMedia';
import { createConversation, conversationProject, conversationReplies, deleteConversation, listConversations } from '../../conversations';
import { deleteProject } from '../../library';
import { freeplay, setFreeAgent } from '../../freeplay';
import { getAgent, preferredAgent } from '../../agents/registry';
import { emit } from '../../events';
import { enqueue } from '../../production/jobs';
import { answerSilentReply, listProjectReplies, enqueueProjectChat } from '../../projectChat';
import { AGENT_IDS, PROJECT_TYPES, type AgentId, type Project, type ProjectType } from '../../types';
import { createProject, defaultSettings, draftProject, planProject, updateProject } from '../../projects';
import { stores } from '../../store';
import { body, HttpError, json, route } from '../router';

async function readPlan(req: Request) {
  const { sentence, agent = preferredAgent(), model, type } = await body<{
    sentence?: string; agent?: AgentId; model?: string; type?: ProjectType;
  }>(req);
  if (!sentence?.trim()) throw new HttpError(400, '说一句这个项目想做什么');
  if (!AGENT_IDS.includes(agent)) throw new HttpError(400, '请选择制作助手');
  if (model !== undefined && typeof model !== 'string') throw new HttpError(400, '请填写模型名');
  return { sentence: sentence.trim(), choice: { agent, model: model?.trim() || undefined }, type };
}

export const projectRoutes = [
  route('DELETE', '/api/projects/:id', (_r, { id }) => {
    deleteProject(id);
    return json({ ok: true });
  }),
  route('PATCH', '/api/freeplay/agent', async req => {
    setFreeAgent(await body(req));
    const space = freeplay();
    emit({ type: 'project', id: space.id });
    return json(space);
  }),
  route('GET', '/api/projects', () => json(stores.projects.all())),
  route('GET', '/api/spaces', () => json([...stores.projects.all(), freeplay()])),
  route('POST', '/api/projects/draft', async (req) => {
    const { sentence, choice, type } = await readPlan(req);
    if (type) {
      if (!PROJECT_TYPES.includes(type)) throw new HttpError(400, '请选择项目类型');
      return json({ name: sentence.slice(0, 16), type, settings: { ...defaultSettings(type), goal: sentence, production: choice } });
    }
    return json(await draftProject(sentence, getAgent(choice), choice));
  }),
  route('POST', '/api/projects/confirm', async (req) => {
    const input = await body<Pick<Project, 'name' | 'type' | 'settings'>>(req);
    if (!input.name?.trim() || !PROJECT_TYPES.includes(input.type)) throw new HttpError(400, '请填写项目名和类型');
    const p = createProject(input);
    emit({ type: 'project', id: p.id });
    return json(p);
  }),
  route('POST', '/api/projects', async (req) => {
    const { sentence, choice } = await readPlan(req);
    return json(enqueue('plan-project', {}, async (log) => {
      const p = await planProject(sentence, getAgent(choice), choice);
      log(`建好了项目 ${p.id}`);
      emit({ type: 'project', id: p.id });
    }));
  }),
  route('PATCH', '/api/projects/:id', async (req, { id }) => {
    if (!stores.projects.get(id)) throw new HttpError(404, `未找到项目 ${id}`);
    const p = updateProject(id, await body(req));
    emit({ type: 'project', id });
    return json(p);
  }),
  route('GET', '/api/projects/:id/conversations', (_r, { id }) => json(listConversations(id))),
  route('POST', '/api/projects/:id/conversations', (_r, { id }) => json(createConversation(id))),
  route('DELETE', '/api/conversations/:id', (_r, { id }) => { deleteConversation(id); return json({ ok: true }); }),
  route('GET', '/api/conversations/:id/replies', async (_r, { id }) => {
    const projectId = conversationProject(id);
    const replies = conversationReplies(projectId, id, listProjectReplies(projectId, id));
    return json({ projectId, replies: await withChatMedia(replies) });
  }),
  route('GET', '/api/projects/:id/replies', async (_r, { id }, url) => {
    const replies = listProjectReplies(id, url.searchParams.get('conversationId') ?? undefined);
    return json(url.searchParams.has('media') ? await withChatMedia(replies) : replies);
  }),
  route('POST', '/api/replies/:id/stop', (_req, { id }) => json(stopReply(id))),
  route('POST', '/api/replies/:id/answer', async (req, { id }) => {
    const b = req.body ? await body<{ tzOffset?: number }>(req).catch(() => undefined) : undefined;
    return json(answerSilentReply(id, { tzOffset: b?.tzOffset }));
  }),
  route('POST', '/api/projects/:id/chat', async (req, { id }, url) => {
    const b = await body<{ conversationId?: string; text?: string; materialIds?: string[]; batchId?: string; tzOffset?: number }>(req);
    const reply = enqueueProjectChat(id, { conversationId: b?.conversationId, text: b?.text, materialIds: b?.materialIds, batchId: b?.batchId, tzOffset: b?.tzOffset });
    return json(reply.status !== 'pending' && url.searchParams.has('media') ? (await withChatMedia([reply]))[0] : reply);
  }),
];
