import { getAgent } from '../../agents/registry';
import { emit } from '../../events';
import { enqueue } from '../../production/jobs';
import { planProject, updateProject } from '../../projects';
import { stores } from '../../store';
import { body, HttpError, json, route } from '../router';

export const projectRoutes = [
  route('GET', '/api/projects', () => json(stores.projects.all())),
  route('POST', '/api/projects', async (req) => {
    const { sentence } = await body<{ sentence?: string }>(req);
    if (!sentence?.trim()) throw new HttpError(400, '说一句这个项目想做什么');
    return json(enqueue('plan-project', {}, async (log) => {
      const p = await planProject(sentence.trim(), getAgent({ agent: 'claude' }));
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
];
