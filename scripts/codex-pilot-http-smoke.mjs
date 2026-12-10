import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomInt, randomUUID } from "node:crypto";
const cli = process.env.DOTPET_TEST_CODEX_CLI;
const remote = process.env.DOTPET_TEST_OLLAMA_URL;
const visionModel = process.env.DOTPET_TEST_VISION_MODEL;
const toolsOnly = process.argv.includes("--tools-only");
const visionOnly = process.argv.includes("--vision-only");
if (!cli || !remote) throw new Error("Set DOTPET_TEST_CODEX_CLI and DOTPET_TEST_OLLAMA_URL");
if (!toolsOnly && !visionModel) throw new Error("Set DOTPET_TEST_VISION_MODEL for screenshot recognition");
const temp = await mkdtemp(join(tmpdir(), "dotpet-pilot-http-"));
const browserProfile = join(temp, "browser-profile");
const captureFixture = join(temp, "capture-fixture.ps1");
const captureMarker = join(temp, "capture-called.txt");
const imageCode = String(randomInt(100000, 999999));
// Dot-pet calls the same capture bridge as production, against a private image
// containing a number that neither the prompt nor the tool metadata reveals.
await writeFile(captureFixture, `\uFEFFparam([string]$Action)
if ($Action -ne 'capture-screen') { exit 2 }
Add-Type -AssemblyName System.Drawing
$bitmap = [Drawing.Bitmap]::new(768, 384)
$drawing = [Drawing.Graphics]::FromImage($bitmap)
$font = [Drawing.Font]::new('Arial', 100, [Drawing.FontStyle]::Bold)
$stream = [IO.MemoryStream]::new()
try {
  $drawing.Clear([Drawing.Color]::White)
  $drawing.DrawString('${imageCode}', $font, [Drawing.Brushes]::Black, 80, 100)
  $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Jpeg)
  [IO.File]::WriteAllText('${captureMarker.replaceAll("'", "''")}', 'captured')
  @{ ok = $true; width = 768; height = 384; imageBase64 = [Convert]::ToBase64String($stream.ToArray()) } | ConvertTo-Json -Compress
} finally { $stream.Dispose(); $font.Dispose(); $drawing.Dispose(); $bitmap.Dispose() }
`, "utf8");
const fixture = createServer((request, response) => { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); response.end('<!doctype html><title>Dot-pet test</title><p>页面识别码 ORANGE-938</p>'); });
await new Promise(resolvePromise => fixture.listen(0, "127.0.0.1", resolvePromise));
const fixtureUrl = `http://127.0.0.1:${fixture.address().port}/`;
const probe = createServer();
await new Promise(resolvePromise => probe.listen(0, "127.0.0.1", resolvePromise));
const port = probe.address().port;
await new Promise(resolvePromise => probe.close(resolvePromise));
const child = spawn(process.execPath, [resolve("server.mjs")], { cwd: process.cwd(), windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, DOT_PET_HOST: "127.0.0.1", DOT_PET_PORT: String(port), DOT_PET_AUTH_CONFIG: join(temp, "auth.json"), DOT_PET_HISTORY_CONFIG: join(temp, "sessions.json"), DOT_PET_INITIAL_USERNAME: "pilot-test", DOT_PET_INITIAL_PASSWORD: "temporary-pilot-password", DOT_PET_CODEX_PILOT: "1", DOT_PET_CODEX_ENGINE: "1", DOT_PET_CODEX_DIAGNOSTICS: "1", DOT_PET_CODEX_CLI: cli, DOT_PET_OLLAMA_URL: remote, DOT_PET_OLLAMA_SEPARATE_MACHINE: "1", DOT_PET_BROWSER_HEADLESS: "1", DOT_PET_BROWSER_PROFILE: browserProfile, DOT_PET_DESKTOP_BRIDGE_SCRIPT: captureFixture, DOT_PET_VISION_MODEL: visionModel || "" } });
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
  if (!visionOnly) {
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
    assert(browserEvents.some(item => /读取受控 Chrome 页面/.test(item.agentEvent || "")), browserBody);
    assert(browserEvents.some(item => /ORANGE-938/.test(item.message?.content || "")), browserBody);
    console.log(JSON.stringify({ realModelToolsPassed: true, sharedHistorySaved: true, browserTools: browserEvents.filter(item => item.agentEvent).map(item => item.agentEvent) }));
  }
  if (!toolsOnly) {
    const screenshotResponse = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: "user", content: "截个图给我看看" }] }), signal: AbortSignal.timeout(30000) });
    const screenshotEvent = JSON.parse((await screenshotResponse.text()).trim());
    const screenshotText = screenshotEvent.message?.content || "";
    const screenshotMatch = /^\[\[screenshot:(s[0-9a-f]{24})\]\]$/.exec(screenshotText);
    if (screenshotMatch) {
      const file = await fetch(`${base}/api/screenshots/${screenshotMatch[1]}`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(file.status, 200); assert.match(file.headers.get("content-type"), /image\/jpeg/);
      assert((await file.arrayBuffer()).byteLength > 100);
      assert.equal((await fetch(`${base}/api/screenshots/${screenshotMatch[1]}`)).status, 401);
    } else assert.fail(screenshotText);
    await unlink(captureMarker);
    const screenshotPrompt = "请截取当前整个桌面并识别画面中的六位编号。调用截图工具，回复编号。";
    const recognition = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: "user", content: screenshotPrompt }] }), signal: AbortSignal.timeout(170000) });
    const recognitionBody = await recognition.text();
    assert.equal(recognition.status, 200, recognitionBody);
    const recognitionEvents = recognitionBody.trim().split("\n").map(line => JSON.parse(line));
    assert(recognitionEvents.some(item => /检查当前桌面画面/.test(item.agentEvent || "")), recognitionBody);
    assert(recognitionEvents.some(item => item.done && item.message?.content?.replace(/[\s-]/g, "").includes(imageCode)), recognitionBody);
    assert.equal(await readFile(captureMarker, "utf8"), "captured");
    console.log(JSON.stringify({ actualVisionModel: visionModel, recognizedFixtureCode: true, mediaRequiresLogin: true }));
  }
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
