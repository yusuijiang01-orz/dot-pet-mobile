import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = await mkdtemp(join(tmpdir(), "dotpet-direct-time-"));
const root = fileURLToPath(new URL("../", import.meta.url));
const history = join(dir, "sessions.json");
const preload = join(dir, "history-fixture.mjs");
// Slow down assistant saves so the test cannot pass merely because the write
// happened to win the race against the second client's history request.
await writeFile(preload, `
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout } from "node:timers/promises";
const writeFile = fs.writeFile;
fs.writeFile = async (path, content, ...args) => {
  if (path === ${JSON.stringify(history + ".tmp")}) {
    const sessions = JSON.parse(content).sessions;
    if (sessions.find(s => s.title === "fixture-fail")?.messages.some(m => m.role === "assistant")) throw new Error("fixture disk write error");
    await setTimeout(160);
  }
  return writeFile(path, content, ...args);
};
syncBuiltinESMExports();
`);
const listen = async server => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
let modelHits = 0;
const upstream = createServer((req, res) => {
  ++modelHits;
  res.end(JSON.stringify({ message: { role: "assistant", content: "普通模型路径" }, done: true }));
});
const upstreamPort = await listen(upstream);
const probe = createServer();
const port = await listen(probe);
await new Promise(resolve => probe.close(resolve));
const base = "http://127.0.0.1:" + port;
const child = spawn(process.execPath, ["--import", pathToFileURL(preload).href, "server.mjs"], { cwd: root, stdio: ["ignore", "ignore", "pipe"], env: {
  ...process.env, TZ: "UTC", DOT_PET_HOST: "127.0.0.1", DOT_PET_PORT: String(port), DOT_PET_AUTH_CONFIG: join(dir, "auth.json"),
  DOT_PET_HISTORY_CONFIG: history, DOT_PET_INITIAL_USERNAME: "fixture", DOT_PET_INITIAL_PASSWORD: "fixture-password",
  DOT_PET_OLLAMA_SEPARATE_MACHINE: "1", DOT_PET_CODEX_ENGINE: "0", DOT_PET_OLLAMA_URL: `http://127.0.0.1:${upstreamPort}`
} });
let stderr = "";
child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-3000); });
const stopped = once(child, "exit");
const req = (path, init) => fetch(base + path, { signal: AbortSignal.timeout(5000), ...init });
const json = { "Content-Type": "application/json" };
try {
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    ready = await req("/").then(async r => { await r.body.cancel(); return r.ok; }).catch(() => false);
    if (!ready) await delay(50);
  }
  assert(ready, stderr);
  async function login() {
    const res = await req("/api/login", { method: "POST", headers: json, body: JSON.stringify({ username: "fixture", password: "fixture-password" }) });
    assert.equal(res.status, 200);
    return { ...json, Authorization: "Bearer " + (await res.json()).token };
  }
  const first = await login(), second = await login();
  const ask = (question, turn, headers = first, prior = []) => req("/api/chat", { method: "POST", headers,
    body: JSON.stringify({ turn, messages: [...prior, { role: "user", content: question }] }) });
  assert.equal((await ask("现在几点了", undefined, json)).status, 401);
  const turnFor = (text, title) => {
    const time = Date.now();
    return { sessionId: randomUUID(), title, createdAt: time, userMessage: { id: randomUUID(), role: "user", text, time }, assistantMessageId: randomUUID() };
  };
  const question = "请问，北京时间现在几点了？";
  const turn = turnFor(question, "fixture-clock");
  const before = Date.now();
  const res = await ask(question, turn);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Dot-Pet-Model"), "time");
  const reader = res.body.getReader();
  let pending = "";
  const decoder = new TextDecoder();
  while (!pending.includes("\n")) {
    const { done, value } = await reader.read();
    assert.equal(done, false);
    pending += decoder.decode(value, { stream: true });
  }
  const result = JSON.parse(pending.split("\n")[0]);
  assert.equal(result.done, true);
  const now = Date.parse(result.created_at);
  assert(now >= before && now <= Date.now());
  // Test against a different time zone from the server process.
  const beijing = new Date(now + 8 * 3600_000).toISOString().slice(11, 16);
  assert.equal(result.message.content, `现在是北京时间 ${beijing}。`);
  const saved = (await (await req("/api/sessions", { headers: second })).json()).sessions.find(s => s.id === turn.sessionId);
  assert.deepEqual(saved.messages.map(m => m.id), [turn.userMessage.id, turn.assistantMessageId]);
  assert.equal(saved.messages.at(-1).text, result.message.content);
  await reader.cancel();
  for (const simple of ["现在几点了？", "几点几分", "What is the current time in Beijing?"]) {
    const reply = await ask(simple);
    assert.equal(reply.headers.get("X-Dot-Pet-Model"), "time");
    await reply.body.cancel();
  }
  const failure = await ask(question, turnFor(question, "fixture-fail"));
  assert.equal(failure.status, 500);
  assert.match((await failure.json()).error, /无法保存/);
  assert.equal(modelHits, 0);
  for (const complex of ["伦敦现在几点？", "现在几点？顺便帮我写个广告", "把「现在几点」翻译成英文"]) {
    const reply = await ask(complex, undefined, first, [{ role: "user", content: "现在几点了" }]);
    assert.notEqual(reply.headers.get("X-Dot-Pet-Model"), "time");
    assert.match(await reply.text(), /普通模型路径/);
  }
  assert.equal(modelHits, 3);
  console.log("PASS: Beijing time without a model, authenticated entry, immediate cross-client history, honest storage error, narrow routing");
} finally {
  child.kill(); await stopped;
  upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
