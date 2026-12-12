import { startDesktop } from './tailscale';
import { recoverJobs } from './production/jobs';
import { startTriggers } from './triggers';
import { startAccountChecks } from './publish/accounts';

recoverJobs();
startTriggers();
startAccountChecks();
const port = Number(process.env.SHIZHEN_PORT ?? 4410);
startDesktop(port);
console.log(`拾帧服务已启动 http://127.0.0.1:${port}`);
