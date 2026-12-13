// Optional local conversation tools. The host watches this job's mailbox.
import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
const [, , action, text, caption] = process.argv;
const inbox = () => JSON.parse(readFileSync('.studio/inbox.json', 'utf8'));
const report = event => appendFileSync('.studio/events', JSON.stringify(event) + '\n');
if (action === 'ask' && text) {
  const start = inbox().length;
  report({ question: text });
  while (inbox().length <= start) await Bun.sleep(250);
} else if (action === 'preview' && text) {
  const image = crypto.randomUUID();
  copyFileSync(text, '.studio/' + image);
  report({ image, text: caption || '检查画面' });
} else if (action === 'step' && text) report({ text });
else if (action !== 'inbox') throw Error('用法：bun studio.mjs ask|step|preview|inbox');
const messages = inbox();
console.log(JSON.stringify(messages));
writeFileSync('.studio/seen', String(messages.length));
