import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// A Node-backed executable fixture keeps this HTTP regression test independent
// of actual model availability and performs no tool calls or external requests.
const temp = await mkdtemp(join(tmpdir(), "dotpet-codex-chat-fixture-"));
const workspace = join(temp, "codex-engine-workspace");
const fixture = join(workspace, "exec");
const root = fileURLToPath(new URL("../", import.meta.url));
const listen = async server => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
let openInference = 0;
const inference = createServer((request, response) => {
  if (request.url !== "/v1/hold") { response.writeHead(404).end(); return; }
  openInference += 1;
  response.once("close", () => { openInference -= 1; });
  response.writeHead(200).write("started\n");
});
let child;
try {
  const upstreamPort = await listen(inference);
  const probe = createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  await mkdir(workspace, { recursive: true });
  await writeFile(fixture, `#!${process.execPath}
(async () => {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  const emit = event => console.log(JSON.stringify(event));
  if (prompt.includes("FIXTURE_HOLD")) {
    const response = await fetch(process.env.CODEX_OSS_BASE_URL + "/hold");
    if (!response.ok) throw new Error("Fixture request failed");
    emit({ type: "turn.started" });
    for await (const chunk of response.body) { /* wait for disconnect */ }
    return;
  }
  emit({ type: "turn.started" });
  const restored = prompt.includes("用户：FIXTURE_FIRST") && prompt.includes("助手：FIXTURE_REPLY");
  emit({ type: "item.completed", item: { type: "agent_message", text: restored ? "FIXTURE_RESTORED" : "FIXTURE_REPLY" } });
})().catch(error => { console.error(error); process.exitCode = 1; });
`, { mode: 0o700 });
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, DOT_PET_HOST: "127.0.0.1", DOT_PET_PORT: String(port), DOT_PET_AUTH_CONFIG: join(temp, "auth.json"),
      DOT_PET_HISTORY_CONFIG: join(temp, "sessions.json"), DOT_PET_INITIAL_USERNAME: "fixture-user", DOT_PET_INITIAL_PASSWORD: "temporary-fixture-password",
      DOT_PET_CODEX_ENGINE: "1", DOT_PET_CODEX_MODEL: "fixture-codex:9b", DOT_PET_CODEX_CLI: process.execPath, DOT_PET_OLLAMA_URL: `http://127.0.0.1:${upstreamPort}`, DOT_PET_OLLAMA_SEPARATE_MACHINE: "1" }
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-3000); });
  const base = `http://127.0.0.1:${port}`;
  async function eventually(check, reason) {
    for (let i = 0; i < 60; i++) {
      if (await check()) return;
      await delay(50);
    }
    assert.fail(`${reason}: ${stderr}`);
  }
  await eventually(() => fetch(base, { signal: AbortSignal.timeout(1000) }).then(async r => { await r.body.cancel(); return r.ok; }).catch(() => false), "Server did not start");
  const login = async () => {
    const response = await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "fixture-user", password: "temporary-fixture-password" }) });
    assert.equal(response.status, 200);
    return { "Content-Type": "application/json", Authorization: `Bearer ${(await response.json()).token}` };
  };
  const firstClient = await login();
  const secondClient = await login();
  const turnFor = (value, sessionId = randomUUID()) => {
    const time = Date.now();
    return { sessionId, title: "Fixture conversation", createdAt: time,
      userMessage: { id: randomUUID(), role: "user", text: value, time }, assistantMessageId: randomUUID() };
  };
  const chat = (turn, messages, signal = AbortSignal.timeout(8000)) => fetch(base + "/api/chat", {
    method: "POST", headers: firstClient, signal,
    body: JSON.stringify({ turn, messages: [...messages, { role: "user", content: turn.userMessage.text }] })
  });
  const sessionFor = async id => {
    const response = await fetch(base + "/api/sessions", { headers: secondClient, signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    return (await response.json()).sessions.find(session => session.id === id);
  };
  const first = turnFor("FIXTURE_FIRST");
  const reply = await chat(first, []);
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get("content-type"), /x-ndjson/);
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let final;
  for (;;) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    const lines = pending.split("\n");
    pending = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const event = JSON.parse(line);
      if (!event.done) continue;
      final = event;
      const saved = await sessionFor(first.sessionId);
      assert.deepEqual(saved.messages.map(message => message.id), [first.userMessage.id, first.assistantMessageId]);
      assert.deepEqual(saved.messages.at(-1).answerRoute, final.answerRoute);
      assert.deepEqual(final.answerRoute, { engine: "codex", model: "fixture-codex:9b",
        switched: false, elapsedMs: final.answerRoute.elapsedMs });
      assert(Number.isInteger(final.answerRoute.elapsedMs) && final.answerRoute.elapsedMs >= 0);
    }
    if (done) break;
  }
  assert.equal(final?.message?.content, "FIXTURE_REPLY");
  const second = turnFor("FIXTURE_NEXT", first.sessionId);
  const followup = await chat(second, [{ role: "user", content: "STALE_CLIENT_COPY" }]);
  assert.equal(followup.status, 200);
  assert.match(await followup.text(), /FIXTURE_RESTORED/);

  const stopped = turnFor("FIXTURE_HOLD");
  const cancel = new AbortController();
  const running = await chat(stopped, [], AbortSignal.any([cancel.signal, AbortSignal.timeout(8000)]));
  assert.equal(running.status, 200);
  assert.equal(openInference, 1);
  cancel.abort();
  await eventually(async () => openInference === 0, "Client abort did not close the simulated inference connection");
  const saved = await sessionFor(stopped.sessionId);
  assert.deepEqual(saved.messages.map(message => message.id), [stopped.userMessage.id]);
  const retry = turnFor("FIXTURE_RETRY", stopped.sessionId);
  const next = await chat(retry, []);
  assert.equal(next.status, 200);
  assert.match(await next.text(), /FIXTURE_REPLY/);
  console.log("Codex chat fixture: shared history, server context, abort propagation, and retry passed");

} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill();
    await Promise.race([exit, delay(1000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exit; }
  }
  if (inference.listening) await new Promise(resolve => { inference.close(resolve); inference.closeAllConnections(); });
  await rm(temp, { recursive: true, force: true });
}
