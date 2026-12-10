import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
const cli = process.env.DOTPET_TEST_CODEX_CLI;
const remote = process.env.DOTPET_TEST_OLLAMA_URL;
if (!cli || !remote) throw new Error("Set DOTPET_TEST_CODEX_CLI and DOTPET_TEST_OLLAMA_URL");
const temp = await mkdtemp(join(tmpdir(), "dotpet-pilot-http-"));
const browserProfile = join(temp, "browser-profile");
const fixture = createServer((request, response) => { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); response.end('<!doctype html><title>Dot-pet test</title><p>页面识别码 ORANGE-938</p>'); });
await new Promise(resolvePromise => fixture.listen(0, "127.0.0.1", resolvePromise));
const fixtureUrl = `http://127.0.0.1:${fixture.address().port}/`;
const probe = createServer();
await new Promise(resolvePromise => probe.listen(0, "127.0.0.1", resolvePromise));
const port = probe.address().port;
await new Promise(resolvePromise => probe.close(resolvePromise));
const child = spawn(process.execPath, [resolve("server.mjs")], { cwd: process.cwd(), windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, DOT_PET_HOST: "127.0.0.1", DOT_PET_PORT: String(port), DOT_PET_AUTH_CONFIG: join(temp, "auth.json"), DOT_PET_INITIAL_USERNAME: "pilot-test", DOT_PET_INITIAL_PASSWORD: "temporary-pilot-password", DOT_PET_CODEX_PILOT: "1", DOT_PET_CODEX_ENGINE: "1", DOT_PET_CODEX_DIAGNOSTICS: "1", DOT_PET_CODEX_CLI: cli, DOT_PET_OLLAMA_URL: remote, DOT_PET_OLLAMA_SEPARATE_MACHINE: "1", DOT_PET_BROWSER_HEADLESS: "1", DOT_PET_BROWSER_PROFILE: browserProfile } });
let stderr = "";
child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-3000); process.stderr.write(chunk); });
try {
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let n = 0; n < 40; n++) { try { if ((await fetch(base)).ok) { ready = true; break; } } catch {} await delay(250); }
  assert(ready, `Temporary server did not start: ${stderr}`);
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "pilot-test", password: "temporary-pilot-password" }) });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const answer = await fetch(`${base}/api/codex-pilot/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: "user", content: "请只回复：连接成功" }] }), signal: AbortSignal.timeout(150000) });
  const content = await answer.text();
  assert.equal(answer.status, 200, content);
  const event = JSON.parse(content.trim());
  assert.match(event.message.content, /连接成功/);
  assert.equal(event.done, true);
  await writeFile(join(temp, "FACT.txt"), "项目识别码 CITRUS-714", "utf8");
  const request = `请读取项目目录 "${temp}" 中的 FACT.txt，告诉我项目识别码。请使用读取项目文件工具。`;
  const time = Date.now();
  const turn = { sessionId: randomUUID(), title: "原型临时对话", createdAt: time, userMessage: { id: randomUUID(), role: "user", text: request, time }, assistantMessageId: randomUUID() };
  const chat = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: "user", content: request }], turn }), signal: AbortSignal.timeout(150000) });
  const chatBody = await chat.text();
  assert.equal(chat.status, 200, chatBody);
  const events = chatBody.trim().split("\n").map(line => JSON.parse(line));
  assert(events.some(item => /读取项目文件/.test(item.agentEvent || "")), chatBody);
  assert(events.some(item => /CITRUS-714/.test(item.message?.content || "")), chatBody);
  const historyResponse = await fetch(`${base}/api/sessions`, { headers: { Authorization: `Bearer ${token}` } });
  const history = await historyResponse.json();
  const session = history.sessions.find(item => item.id === turn.sessionId);
  assert(session?.messages.some(item => item.id === turn.userMessage.id));
  assert(session?.messages.some(item => item.id === turn.assistantMessageId && /CITRUS-714/.test(item.text)));
  const browserRequest = `请用 Chrome 浏览器打开 ${fixtureUrl} ，读取网页上的页面识别码。请调用浏览器工具。`;
  const browserChat = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: "user", content: browserRequest }] }), signal: AbortSignal.timeout(150000) });
  const browserBody = await browserChat.text();
  assert.equal(browserChat.status, 200, browserBody);
  const browserEvents = browserBody.trim().split("\n").map(line => JSON.parse(line));
  assert(browserEvents.some(item => /打开网页/.test(item.agentEvent || "")), browserBody);
  assert(browserEvents.some(item => /ORANGE-938/.test(item.message?.content || "")), browserBody);
  const screenshotResponse = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: "user", content: "截个图给我看看" }] }), signal: AbortSignal.timeout(30000) });
  const screenshotEvent = JSON.parse((await screenshotResponse.text()).trim());
  const screenshotText = screenshotEvent.message?.content || "";
  const screenshotMatch = /^\[\[screenshot:(s[0-9a-f]{24})\]\]$/.exec(screenshotText);
  let screenshotStatus;
  if (screenshotMatch) {
    const file = await fetch(`${base}/api/screenshots/${screenshotMatch[1]}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(file.status, 200); assert.match(file.headers.get("content-type"), /image\/jpeg/);
    assert((await file.arrayBuffer()).byteLength > 100);
    assert.equal((await fetch(`${base}/api/screenshots/${screenshotMatch[1]}`)).status, 401);
    screenshotStatus = "captured and authenticated";
  } else { assert.match(screenshotText, /无法截取桌面/); screenshotStatus = screenshotText; }
  console.log(JSON.stringify({ ok: true, pilotReply: event.message.content, chatTools: events.filter(item => item.agentEvent).map(item => item.agentEvent), chatReply: events.find(item => item.message?.content)?.message.content, sharedHistorySaved: true, browserTools: browserEvents.filter(item => item.agentEvent).map(item => item.agentEvent), screenshotStatus }));
} finally {
  try {
    const debugPort = Number((await readFile(join(browserProfile, "DevToolsActivePort"), "utf8")).split(/\s+/)[0]);
    const version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolvePromise, reject) => { const timer = setTimeout(() => reject(new Error("close timeout")), 3000); socket.addEventListener("open", () => { clearTimeout(timer); socket.send(JSON.stringify({ id: 1, method: "Browser.close" })); resolvePromise(); }, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    socket.close();
    await delay(1000);
  } catch {}
  await new Promise(resolvePromise => fixture.close(resolvePromise));
  child.kill();
  await Promise.race([new Promise(resolvePromise => child.once("exit", resolvePromise)), delay(3000)]);
  await rm(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 });
}
