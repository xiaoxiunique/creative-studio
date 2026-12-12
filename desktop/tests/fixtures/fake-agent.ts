// Prints the JSON lines in FAKE_AGENT_LINES (newline separated) to stdout, ignoring argv.
const lines = (process.env.FAKE_AGENT_LINES ?? '').split('\n').filter(Boolean);
for (const l of lines) console.log(l);
