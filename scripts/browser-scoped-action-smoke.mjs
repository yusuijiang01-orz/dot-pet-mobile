import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { executeAgentTool } from "../agent-tools.mjs";
import { deriveInteractionAuthorization } from "../interaction-authorization.mjs";

const tempRoot = await mkdtemp(join(tmpdir(), "dotpet-scoped-browser-smoke-"));
const profile = join(tempRoot, "chrome-profile");
const oldProfile = process.env.DOT_PET_BROWSER_PROFILE;
const oldHeadless = process.env.DOT_PET_BROWSER_HEADLESS;
process.env.DOT_PET_BROWSER_PROFILE = profile;
process.env.DOT_PET_BROWSER_HEADLESS = "1";
let receivedPosts = 0;
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Scoped browser fixture</title></head><body><label for="message">Message</label><input id="message" aria-label="Message"><button id="continue" type="button">Continue</button><output id="result"></output><script>document.querySelector('#continue').onclick=()=>document.querySelector('#result').textContent='continued'</script></body></html>`;
const submitHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Submit fixture</title></head><body><form method="post" action="/submit"><button type="submit">Continue</button></form></body></html>`;
const fixture = createServer(async (request, response) => {
  if (request.url === "/") { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return response.end(html); }
  if (request.url === "/submit-page") { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return response.end(submitHtml); }
  if (request.url === "/submit" && request.method === "POST") { receivedPosts += 1; response.writeHead(204); return response.end(); }
  response.writeHead(404); response.end();
});

async function closeFixture() {
  if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
}

async function closeControlledChrome() {
  try {
    const port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\s+/)[0]);
    if (!port) return false;
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Chrome DevTools close timeout")), 3000);
      socket.addEventListener("open", () => { clearTimeout(timer); socket.send(JSON.stringify({ id: 1, method: "Browser.close" })); resolve(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Chrome DevTools close failed")); }, { once: true });
    });
    try { socket.close(); } catch {}
    await delay(1000);
    return true;
  } catch { return false; }
}

try {
  const port = await new Promise((resolve, reject) => { fixture.once("error", reject); fixture.listen(0, "127.0.0.1", () => resolve(fixture.address().port)); });
  const url = `http://127.0.0.1:${port}/`;
  const submitUrl = `http://127.0.0.1:${port}/submit-page`;
  const userText = `请用 Chrome 打开 ${url}，填写 Message 输入框并点击 Continue。`;
  const authorization = deriveInteractionAuthorization(userText);
  let approvals = 0;
  const requestApproval = async () => { approvals += 1; return { approved: false, reason: "测试拒绝高影响操作" }; };

  const opened = await executeAgentTool("browser_navigate", { url }, { userText, actionAuthorization: authorization });
  assert.equal(opened.ok, true);
  const observed = await executeAgentTool("browser_observe", {}, { userText, actionAuthorization: authorization });
  assert.equal(observed.ok, true);
  const filled = await executeAgentTool("browser_set_text", { target: "Message", text: "authorized message" }, { userText, actionAuthorization: authorization, requestApproval });
  assert.equal(filled.ok, true);
  const clicked = await executeAgentTool("browser_click", { text: "Continue" }, { userText, actionAuthorization: authorization, requestApproval });
  assert.equal(clicked.ok, true);
  assert.equal(approvals, 0, "明确授权网站里的普通控件操作不应反复弹确认");

  const observedClick = await executeAgentTool("browser_observe", {}, { userText, actionAuthorization: authorization });
  assert(observedClick.data.text.includes("continued"));
  const offScope = await executeAgentTool("browser_navigate", { url: "https://example.org/" }, { userText, actionAuthorization: authorization });
  assert.equal(offScope.ok, false, "不能从授权的本地测试站跳到其他域名");

  const submitNavigation = await executeAgentTool("browser_navigate", { url: submitUrl }, { userText, actionAuthorization: authorization });
  assert.equal(submitNavigation.ok, true);
  const submitResult = await executeAgentTool("browser_click", { text: "Continue" }, { userText, actionAuthorization: authorization, requestApproval });
  assert.equal(submitResult.ok, false, "表单提交仍应要求确认");
  assert.equal(approvals, 1);
  assert.equal(receivedPosts, 0, "拒绝后表单没有提交");

  console.log(JSON.stringify({ ok: true, allowedOrdinaryActions: ["fill input", "click non-submit button"], blocked: ["cross-domain navigation", "form submit without approval"], approvals, receivedPosts }, null, 2));
} finally {
  await closeControlledChrome();
  await closeFixture();
  if (oldProfile === undefined) delete process.env.DOT_PET_BROWSER_PROFILE; else process.env.DOT_PET_BROWSER_PROFILE = oldProfile;
  if (oldHeadless === undefined) delete process.env.DOT_PET_BROWSER_HEADLESS; else process.env.DOT_PET_BROWSER_HEADLESS = oldHeadless;
  const resolvedTemp = join(tempRoot);
  if (resolvedTemp.startsWith(tmpdir()) && resolvedTemp.split(/[\\/]/).at(-1).startsWith("dotpet-scoped-browser-smoke-")) await rm(resolvedTemp, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 });
}
