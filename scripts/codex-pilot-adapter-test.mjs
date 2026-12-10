import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { runCodexPilot } from "../codex-pilot-adapter.mjs";

function fakeProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { child.killed = true; return true; };
  return child;
}
const options = { executable: "codex", ollamaUrl: "http://127.0.0.1:11435", model: "fixture", workspace: process.cwd() };
const child = fakeProcess();
let launched;
const pending = runCodexPilot([{ role: "user", content: "你好" }], { ...options, spawnProcess: (exe, args, opts) => { launched = { exe, args, opts }; return child; } });
child.stdout.write('{"type":"turn.started"}\n{"type":"item.completed","item":{"type":"reasoning","text":"private"}}\n');
child.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"正在处理"}}\n');
child.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"你好"}}\n');
child.emit("close", 0);
assert.equal((await pending).assistantReply, "你好");
assert(launched.args.includes("--ignore-user-config"));
assert(launched.args.includes("read-only"));
assert.equal(launched.opts.env.CODEX_APP_TOOLS_PIPE_PATH, undefined);
const controller = new AbortController();
const abortChild = fakeProcess();
const aborted = runCodexPilot([{ role: "user", content: "停止" }], { ...options, signal: controller.signal, spawnProcess: () => abortChild });
controller.abort();
assert.equal(abortChild.killed, true);
abortChild.emit("close", null);
await assert.rejects(aborted, error => error.name === "AbortError");
const failedChild = fakeProcess();
const failed = runCodexPilot([{ role: "user", content: "你好" }], { ...options, spawnProcess: () => failedChild });
failedChild.stdout.write('{"type":"turn.failed","error":{"message":"model error"}}\n');
failedChild.emit("close", 1);
await assert.rejects(failed, /model error/);
console.log("Codex pilot adapter: output, error, and cancellation checks passed");
