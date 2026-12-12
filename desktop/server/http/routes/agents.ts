import { listAgents } from '../../agents/registry';
import { json, route } from '../router';

export const agentRoutes = [route('GET', '/api/agents', async () => json(await listAgents()))];
