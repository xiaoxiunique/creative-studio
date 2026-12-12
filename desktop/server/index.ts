import { startServer } from './http/app';
import { recoverJobs } from './production/jobs';
import { startTriggers } from './triggers';

recoverJobs();
startTriggers();
const port = Number(process.env.SHIZHEN_PORT ?? 4410);
startServer({ port, hostname: '0.0.0.0' });
console.log(`拾帧服务已启动 http://127.0.0.1:${port}`);
