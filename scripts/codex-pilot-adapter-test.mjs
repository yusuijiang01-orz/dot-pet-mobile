import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { runCodexPilot } from "../codex-pilot-adapter.mjs";

function fakeProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { child.killed = true; return true; };
  return child;
}
const workspace = await mkdtemp(join(tmpdir(), "dotpet-codex-adapter-"));
const options = { executable: "codex", ollamaUrl: "http://127.0.0.1:11435", model: "fixture", workspace };

function startFixture(messages, signal) {
  const child = fakeProcess();
  let onLaunch;
  const launched = new Promise(resolve => { onLaunch = resolve; });
  const pending = runCodexPilot(messages, {
    ...options, signal,
    spawnProcess: (exe, args, opts) => {
      onLaunch({ exe, args, opts });
      return child;
    }
  });
  return { child, launched, pending };
}

try {
  const { child, launched, pending } = startFixture([
    { role: "user", content: "你好" },
    { role: "assistant", content: "你好，今天想聊点什么？" },
    { role: "assistant", content: "gpt6-cost-saver mode. Weekly quota unknown." },
    { role: "user", content: "奥本海默。" }
  ]);
  const { args, opts } = await Promise.race([launched, pending]);
  let prompt = "";
  for await (const chunk of child.stdin) prompt += chunk;
  assert.match(prompt, /奥本海默/);
  assert.match(prompt, /今天想聊点什么/);
  assert.doesNotMatch(prompt, /gpt6-cost-saver|weekly quota/i);
  child.stdout.write('{"type":"turn.started"}\n{"type":"item.completed","item":{"type":"reasoning","text":"private"}}\n');
  child.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"正在处理"}}\n');
  child.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"奥本海默"}}\n');
  child.emit("close", 0);
  assert.equal((await pending).assistantReply, "奥本海默");
  assert(args.includes("--ignore-user-config"));
  assert(args.includes("read-only"));
  assert.equal(opts.env.CODEX_APP_TOOLS_PIPE_PATH, undefined);
  assert.equal(opts.env.CODEX_HOME, join(workspace, ".codex-runtime"));

  const controller = new AbortController();
  const aborted = startFixture([{ role: "user", content: "停止" }], controller.signal);
  await Promise.race([aborted.launched, aborted.pending]);
  controller.abort();
  assert.equal(aborted.child.killed, true);
  aborted.child.emit("close", null);
  await assert.rejects(aborted.pending, error => error.name === "AbortError");

  const failed = startFixture([{ role: "user", content: "你好" }]);
  await Promise.race([failed.launched, failed.pending]);
  failed.child.stdout.write('{"type":"turn.failed","error":{"message":"model error"}}\n');
  failed.child.emit("close", 1);
  await assert.rejects(failed.pending, /model error/);
  console.log("Codex pilot adapter: isolated context, output, error and cancellation checks passed");
} finally {
  await rm(workspace, { recursive: true, force: true });
}
