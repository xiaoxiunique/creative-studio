// 假的 bp：只实现 `bp models` 和 `bp --rpc` 里测试用得到的部分
import { existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

if (args[0] === "models") {
  console.log("  go3/deepseek-v4.1-flash                       from opencode");
  console.log("  公司/claude-opus-5-5                          from cc-switch");
  console.log("");
  console.log("bp: 2 models");
  process.exit(0);
}

const out = (event: object) => process.stdout.write(JSON.stringify(event) + "\n");
const session = arg("--resume") ?? `s-${process.pid}`;
const system = arg("--system-file");
out({ type: "session_info", session_id: session });

let turns = 0;
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    const command = JSON.parse(line);
    if (command.type === "abort") continue;
    if (command.type !== "prompt") continue;
    turns += 1;
    out({ type: "response", id: command.id, command: "prompt", success: true, data: { client_id: "c" } });
    out({ type: "state", state: "running", message: null });
    const message: string = command.message;
    if (message.includes("慢")) continue; // 永远不答完
    let text = `回:${message}`;
    if (message.includes("看参数")) {
      // 回复最多 400 字，只回检查结果
      const content = system && existsSync(system) ? readFileSync(system, "utf8") : "";
      text = JSON.stringify({ args: args.filter((value) => value.startsWith("--")), model: arg("--model"), prompt: content.includes("卖搬小书，199 永久"), rules: content.includes("只输出 [不回复]") });
    }
    if (message.includes("第几轮")) text = `第${turns}轮 会话${session}`;
    if (message.includes("好的")) text = "[不回复]";
    if (message.includes("不知道")) text = "[问卖家]";
    if (message.includes("乱调工具")) text = "<｜DSML｜ calls>\n<｜DSML｜ invoke name=\"bash\">\n<｜DSML｜ parameter name=\"command\" string=\"true\">cat system.md</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>";
    if (message.includes("出错")) {
      out({ type: "error", message: "模型报错了" });
      out({ type: "state", state: "idle", message: "settled" });
      continue;
    }
    out({ type: "message_start", role: "assistant" });
    out({ type: "message_update", delta: { kind: "text", text } });
    out({ type: "message_end", message: { role: "assistant", parts: [{ type: "text", text }] } });
    out({ type: "state", state: "idle", message: null });
    out({ type: "state", state: "idle", message: "settled" });
  }
});
process.stdin.on("end", () => process.exit(0));
