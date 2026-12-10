import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const dir = await mkdtemp(join(tmpdir(), "dotpet-routing-"));
const hits = [];
const upstream = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.url === "/v1/models") {
    assert.equal(req.headers.authorization, "Bearer fixture-key");
    res.end(JSON.stringify({ data: [{ id: "tool-model" }, { id: "chat-model" }] }));
    return;
  }
  const body = JSON.parse(raw);
  hits.push(body.model);
  assert.equal(req.url, "/v1/chat/completions");
  assert.equal(req.headers.authorization, "Bearer fixture-key");
  if (body.model === "failed" || body.messages.at(-1).role === "tool") {
    res.writeHead(503); res.end(); return;
  }
  const message = body.model === "uses-tools"
    ? { role: "assistant", tool_calls: [{ id: "call1", type: "function", function: { name: "list_skills", arguments: "{}" } }] }
    : { role: "assistant", content: "模型切换成功" };
  res.end(JSON.stringify({ choices: [{ message }] }));
});
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
const upstreamPort = await listen(upstream);
const placeholder = createServer();
const port = await listen(placeholder);
await new Promise(resolve => placeholder.close(resolve));
const base = "http://127.0.0.1:" + port;
const child = spawn(process.execPath, ["server.mjs"], { stdio: "ignore", windowsHide: true, env: {
  ...process.env, DOT_PET_HOST: "127.0.0.1", DOT_PET_PORT: String(port), DOT_PET_AUTH_CONFIG: join(dir, "auth.json"),
  DOT_PET_INITIAL_USERNAME: "fixture", DOT_PET_INITIAL_PASSWORD: "fixture-password",
  DOT_PET_OLLAMA_SEPARATE_MACHINE: "1", DOT_PET_CODEX_ENGINE: "1", DOT_PET_CODEX_CLI: join(dir, "missing.exe")
} });
const stopped = once(child, "exit");
try {
  for (let i = 0; i < 80; i++) {
    if (await fetch(base).then(r => r.ok).catch(() => false)) break;
    await delay(100);
  }
  const json = { "Content-Type": "application/json" };
  const login = await fetch(base + "/api/login", { method: "POST", headers: json, body: JSON.stringify({ username: "fixture", password: "fixture-password" }) });
  const { token } = await login.json();
  const headers = { ...json, Authorization: "Bearer " + token };
  const settings = base + "/api/chat-models";
  assert.equal((await fetch(settings)).status, 401);
  assert.equal((await fetch(base + "/api/chat-models/discover", { method: "POST", headers: json, body: "{}" })).status, 401);
  assert.equal((await fetch(base + "/chat-models.json")).status, 404);
  let state = await (await fetch(settings, { headers })).json();
  const [local] = state.models;
  assert.equal(local.id, "ollama");
  const build = id => ({ id, enabled: true, name: id, model: id, key: "fixture-key", baseUrl: "http://127.0.0.1:" + upstreamPort + "/v1" });
  const put = input => fetch(settings, { method: "PUT", headers, body: JSON.stringify(input) });
  async function save(models, selection) {
    const res = await put({ ...state, models, selection });
    assert.equal(res.status, 200);
    state = await res.json();
    assert(!JSON.stringify(state).includes("fixture-key"));
  }
  async function chat(text) {
    const res = await fetch(base + "/api/chat", { method: "POST", headers, body: JSON.stringify({ messages: [{ role: "user", content: text }] }) });
    return (await res.text()).trim().split("\n").map(JSON.parse);
  }
  const stale = state;
  const privateProfile = { ...build("private"), id: randomUUID(), enabled: false };
  await save([local, build("failed"), build("good"), privateProfile], "auto");
  assert.equal(state.models.find(model => model.id === privateProfile.id).hasKey, true);
  assert(!(await readFile(join(dir, "chat-models.json"), "utf8")).includes("fixture-key"));
  const discovery = await fetch(base + "/api/chat-models/discover", {
    method: "POST", headers, body: JSON.stringify({ profileId: privateProfile.id, baseUrl: "http://127.0.0.1:" + upstreamPort + "/v1" })
  });
  assert.deepEqual((await discovery.json()).models, ["tool-model", "chat-model"]);
  assert.equal((await put(stale)).status, 409);
  let events = await chat("你好");
  assert.deepEqual(hits.splice(0), ["failed", "good"]);
  assert(events.some(e => e.agentEvent?.includes("正在切换至 failed")));
  assert.equal(events.at(-1).message.content, "模型切换成功");
  const changed = state.models.map(m => m.id === "good" ? { ...m, baseUrl: "https://example.org/v1" } : m);
  assert.equal((await put({ ...state, models: changed })).status, 400);
  await save(state.models, "good");
  assert.equal((await chat("你好")).at(-1).message.content, "模型切换成功");
  assert.deepEqual(hits.splice(0), ["good"]);
  await save(state.models, "failed");
  assert((await chat("你好")).at(-1).error.includes("503"));
  assert.deepEqual(hits.splice(0), ["failed"]);
  await save([build("uses-tools"), build("good"), { ...local, enabled: false }], "auto");
  events = await chat("查看技能");
  assert(events.some(e => e.agentEvent?.includes("查看技能")));
  assert(events.at(-1).error.includes("503"));
  assert.deepEqual(hits, ["uses-tools", "uses-tools"]);
  console.log("PASS: default Ollama, authenticated settings, secret retention, ordered failover, manual selection, no tool replay, stale updates");
} finally {
  child.kill(); await stopped;
  upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
