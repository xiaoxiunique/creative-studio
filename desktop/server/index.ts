import { recoverReplies } from './replyQueue';
import { startDesktop } from './tailscale';
import { stopCommands } from './agents/run';
import { recoverJobs, stopJobs } from './production/jobs';
import { restartFilmJob } from './production/agentFilm';
import { resumeMaterials, startTriggers } from './triggers';
import { startAccountChecks } from './publish/accounts';
import { resumeSpeech, stopSpeech } from './media/speech';

recoverReplies();
recoverJobs(restartFilmJob);
resumeSpeech();
const stopTriggers = startTriggers();
resumeMaterials();
startAccountChecks();
const port = Number(process.env.SHIZHEN_PORT ?? 4410);
startDesktop(port);
console.log(`拾帧服务已启动 http://127.0.0.1:${port}`);

async function shutdown() {
  stopTriggers();
  await Promise.all([stopJobs(), stopSpeech(), stopCommands()]);
  process.exit(0);
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
