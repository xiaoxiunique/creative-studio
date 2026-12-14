// CP __NS_sig3: md5(compact JSON body) then plugin.call("$encode", [md5]).
// stdin: raw JSON string to sign. stdout: {"ok":true,"md5":"...","sig":"..."}
global.window = global;
global.self = global;
window.document = {
  cookie: "",
  createElement() { return { style: {}, setAttribute() {}, getContext() { return {}; } }; },
  addEventListener() {},
  documentElement: {},
};
try { window.navigator = { userAgent: "Mozilla/5.0", platform: "MacIntel" }; } catch (e) { Object.defineProperty(window, "navigator", { value: { userAgent: "Mozilla/5.0", platform: "MacIntel" }, configurable: true }); }
window.location = new URL("https://cp.kuaishou.com/article/comment");

const e = { exports: {} };
const factory = require("./cp_sig3_plugin.cjs");
factory(e);
const plugin = e.exports;
const crypto = require("crypto");

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  const md5 = crypto.createHash("md5").update(input, "utf8").digest("hex");
  plugin.call("$encode", [md5, {
    suc(sig) { process.stdout.write(JSON.stringify({ ok: true, md5, sig })); },
    err(err) { process.stdout.write(JSON.stringify({ ok: false, err: String(err) })); process.exit(1); },
  }]);
});
