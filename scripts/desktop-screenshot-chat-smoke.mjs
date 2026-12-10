import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") throw new Error("Run this isolated screenshot fixture on Windows.");
const root = fileURLToPath(new URL("../", import.meta.url));
const tmp = await mkdtemp(join(tmpdir(), "dotpet-screenshot-chat-"));
const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z";
let child;
try {
  const fixture = join(tmp, "desktop-bridge-fixture.ps1");
  const fail = join(tmp, "fail-capture");
  const psQuote = value => `'${value.replaceAll("'", "''")}'`;
  // Run Windows PowerShell hidden with a fixture script that emits generated
  // image bytes. It never captures or interacts with the real desktop.
  await writeFile(fixture, `param([string]$Action)
if ($Action -ne 'capture-screen') { exit 2 }
if (Test-Path -LiteralPath ${psQuote(fail)}) { [Console]::Error.WriteLine('fixture capture failure'); exit 1 }
@{ ok = $true; width = 2; height = 2; imageBase64 = '${jpeg}' } | ConvertTo-Json -Compress
`, "utf8");
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server.mjs"], { cwd: root, stdio: ["ignore", "ignore", "pipe"], windowsHide: true, env: {
    ...process.env, DOT_PET_DESKTOP_BRIDGE_SCRIPT: fixture, DOT_PET_HOST: "127.0.0.1", DOT_PET_PORT: String(port),
    DOT_PET_AUTH_CONFIG: join(tmp, "auth.json"), DOT_PET_HISTORY_CONFIG: join(tmp, "sessions.json"),
    DOT_PET_INITIAL_USERNAME: "screen-test", DOT_PET_INITIAL_PASSWORD: "temporary-fixture-password",
    DOT_PET_OLLAMA_URL: "http://127.0.0.1:9", DOT_PET_OLLAMA_SEPARATE_MACHINE: "1", DOT_PET_VISION_MODEL: "", DOT_PET_CODEX_ENGINE: "1", DOT_PET_CODEX_CLI: ""
  } });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-3000); });
  let ready = false;
  for (let n = 0; n < 60; n++) {
    try { const r = await fetch(base, { signal: AbortSignal.timeout(1000) }); await r.body.cancel(); if (r.ok) { ready = true; break; } }
    catch {}
    await delay(60);
  }
  assert(ready, stderr);
  const json = { "Content-Type": "application/json" };
  const login = await fetch(base + "/api/login", { method: "POST", headers: json, body: JSON.stringify({ username: "screen-test", password: "temporary-fixture-password" }) });
  assert.equal(login.status, 200);
  const headers = { ...json, Authorization: `Bearer ${(await login.json()).token}` };
  const chat = (text, auth = headers, previous = []) => fetch(base + "/api/chat", { method: "POST", headers: auth, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ messages: [...previous, { role: "user", content: text }] }) });
  assert.equal((await chat("截个图看看当前桌面。", json)).status, 401);
  let id;
  for (const text of ["截个图看看当前桌面。", "截个图给我看看", "麻烦截一张当前桌面的截图发给我", "请截一下屏幕", "当前桌面截个图"]) {
    const result = await chat(text);
    const body = await result.text();
    assert.equal(result.status, 200, body);
    assert.equal(result.headers.get("X-Dot-Pet-Model"), "direct");
    const event = JSON.parse(body);
    assert.equal(event.done, true);
    const match = /^\[\[screenshot:(s[0-9a-f]{24})\]\]$/.exec(event.message.content);
    assert(match, body);
    [, id] = match;
  }
  const url = `${base}/api/screenshots/${id}`;
  assert.equal((await fetch(url)).status, 401);
  const image = await fetch(url, { headers });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(jpeg, "base64"));
  assert.equal(image.headers.get("cache-control"), "private, no-store");
  for (const text of ["不要截个图看看当前桌面", "截个图看看当前网页", "截个图看看当前桌面并发到 GitHub", "今天几号？"]) {
    const result = await chat(text, headers, [{ role: "user", content: "截个图看看当前桌面。" }]);
    assert.doesNotMatch(await result.text(), /\[\[screenshot:/u, text);
  }
  await writeFile(fail, "");
  const failure = await chat("截个图看看当前桌面。");
  const failedText = JSON.parse(await failure.text()).message.content;
  assert.match(failedText, /^当前无法截取桌面.*fixture capture failure/u);
  assert.equal((await readdir(join(tmp, "screenshots"))).length, 5);
  console.log("Desktop screenshot chat: direct request, media authentication, and honest capture failure passed");
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill();
    await Promise.race([exit, delay(1000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exit; }
  }
  await rm(tmp, { recursive: true, force: true });
}
