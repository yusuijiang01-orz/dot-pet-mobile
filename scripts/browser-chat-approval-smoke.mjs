import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tempRoot = await mkdtemp(join(tmpdir(), "dotpet-browser-chat-smoke-"));
const authDirectory = join(tempRoot, "auth");
const browserProfile = join(tempRoot, "chrome-profile");
const uiBrowserProfile = join(tempRoot, "ui-chrome-profile");
const authPath = join(authDirectory, "auth.json");
const username = "smoke-user";
const password = "temporary-smoke-password";
const prompt = "请在 Chrome 浏览器打开本地测试网页，读取页面内容，把 dotpet-smoke 填入输入框并点击提交按钮。";
const fixtureHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>Dot-pet local fixture</title></head><body><h1>Browser approval fixture</h1><label for="message">Message</label><textarea id="message" placeholder="Message"></textarea><button id="commit" type="button">Commit</button><output id="result"></output><script>document.querySelector('#commit').addEventListener('click',async()=>{const value=document.querySelector('#message').value;await fetch('/commit',{method:'POST',body:value});document.querySelector('#result').textContent='committed: '+value})</script></body></html>`;

let fixtureServer;
let ollamaServer;
let child;
let childOutput = "";
let browserClosed = false;
let uiBrowserClosed = false;
let uiChrome;
let childExitPromise;
let fixturePort;
let fixtureUrl;
let appUrl;
let committedValue = "";
const toolsIssued = [];
const toolArguments = [];
const mockTrace = [];

function listen(server) {
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolvePromise(server.address().port);
    });
  });
}

function closeServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise(resolvePromise => server.close(() => resolvePromise()));
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
}

function json(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

function ollamaTool(name, args) {
  return { function: { name, arguments: JSON.stringify(args) } };
}

async function handleOllama(request, response) {
  if (request.method === "GET" && request.url === "/api/tags") {
    return json(response, 200, { models: [{ name: "smoke:latest" }] });
  }
  if (request.method !== "POST" || request.url !== "/api/chat") return json(response, 404, { error: "not found" });
  let body = "";
  for await (const chunk of request) body += chunk;
  const messages = JSON.parse(body).messages || [];
  const last = messages.at(-1);
  mockTrace.push({ role: last?.role, tool: last?.tool_name || "", content: String(last?.content || "").slice(0, 700) });
  let toolCall;
  if (last?.role === "tool" && String(last.content || "").includes('"error"')) {
    return json(response, 200, { model: "smoke:latest", message: { role: "assistant", content: `浏览器工具失败：${String(last.content).slice(0, 350)}` }, done: true, done_reason: "stop" });
  }
  if (last?.role === "user" && String(last.content || "").includes("电脑屏幕")) {
    toolCall = ollamaTool("capture_desktop_screen", {});
    toolsIssued.push("capture_desktop_screen");
  } else if (last?.role === "tool" && last.tool_name === "capture_desktop_screen") {
    return json(response, 200, { model: "smoke:latest", message: { role: "assistant", content: String(last.content || "") }, done: true, done_reason: "stop" });
  } else if (last?.role === "user") {
    toolCall = ollamaTool("browser_navigate", { url: `http://127.0.0.1:${fixturePort}/` });
    toolsIssued.push("browser_navigate");
  } else if (last?.tool_name === "browser_navigate") {
    toolCall = ollamaTool("browser_observe", {});
    toolsIssued.push("browser_observe");
  } else if (last?.tool_name === "browser_observe" && !messages.some(item => item.tool_name === "browser_set_text")) {
    toolCall = ollamaTool("browser_set_text", { target: "Message", text: "dotpet-smoke" });
    toolsIssued.push("browser_set_text");
  } else if (last?.tool_name === "browser_set_text") {
    toolCall = ollamaTool("browser_click", { text: "Commit" });
    toolsIssued.push("browser_click");
  } else if (last?.tool_name === "browser_click") {
    const answer = "完成：页面反馈为 committed: dotpet-smoke。";
    return json(response, 200, { model: "smoke:latest", message: { role: "assistant", content: answer }, done: true, done_reason: "stop" });
  }
  if (toolCall) {
    toolArguments.push({ name: toolCall.function.name, arguments: toolCall.function.arguments });
    return json(response, 200, { model: "smoke:latest", message: { role: "assistant", content: "", tool_calls: [toolCall] }, done: true, done_reason: "stop" });
  }

  const output = messages.filter(item => item.role === "tool").at(-1)?.content || "";
  const answer = output.includes("committed: dotpet-smoke")
    ? "完成：页面已读取，输入和点击都已批准；页面反馈为 committed: dotpet-smoke。"
    : "测试失败：最终页面没有报告预期的提交内容。";
  return json(response, 200, { model: "smoke:latest", message: { role: "assistant", content: answer }, done: true, done_reason: "stop" });
}

async function waitUntil(check, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) { lastError = error; }
    await delay(150);
  }
  throw new Error(`${label}超时${lastError ? `：${lastError.message}` : "。"}`);
}

async function closeChromeProfile(profile) {
  try {
    const port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\s+/)[0]);
    if (!port) return;
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("无法关闭隔离测试 Chrome。")), 3000);
      socket.addEventListener("open", () => {
        socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
      }, { once: true });
      socket.addEventListener("message", event => {
        try { if (JSON.parse(event.data).id === 1) { clearTimeout(timer); socket.close(); resolvePromise(); } } catch {}
      });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("关闭隔离测试 Chrome 失败。")); }, { once: true });
    });
    await waitUntil(async () => {
      try { await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(300) }); return false; }
      catch { return true; }
    }, "等待隔离 Chrome 退出", 5000);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    console.error(`隔离 Chrome 收尾：${error.message}`);
    return false;
  }
}

async function controlledPageTarget() {
  const port = Number((await readFile(join(uiBrowserProfile, "DevToolsActivePort"), "utf8")).split(/\s+/)[0]);
  if (!port) throw new Error("隔离 Dot-pet UI 浏览器没有 DevTools 端口。");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find(target => target.type === "page" && target.webSocketDebuggerUrl);
  if (!page) throw new Error("隔离 Dot-pet UI 浏览器没有网页标签。");
  return page;
}

async function uiCommand(method, params = {}) {
  const page = await controlledPageTarget();
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const id = 1;
  try {
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("UI 浏览器 DevTools 连接超时。")), 5000);
      socket.addEventListener("open", () => { clearTimeout(timer); resolvePromise(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("无法连接隔离 UI 浏览器。")); }, { once: true });
    });
    return await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error(`UI 浏览器命令超时：${method}`)), 8000);
      socket.addEventListener("message", event => {
        const message = JSON.parse(event.data);
        if (message.id !== id) return;
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message || "UI 浏览器命令失败。"));
        else resolvePromise(message.result || {});
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  } finally { try { socket.close(); } catch {} }
}

async function uiEvaluate(expression) {
  const result = await uiCommand("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "UI 页面脚本执行失败。");
  return result.result?.value;
}

try {
  await mkdir(authDirectory, { recursive: true });
  fixtureServer = createServer(async (request, response) => {
    if (request.url === "/" && request.method === "GET") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return response.end(fixtureHtml);
    }
    if (request.url === "/commit" && request.method === "POST") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      committedValue = Buffer.concat(chunks).toString("utf8");
      response.writeHead(204); return response.end();
    }
    response.writeHead(404); response.end();
  });
  fixturePort = await listen(fixtureServer);
  fixtureUrl = `http://127.0.0.1:${fixturePort}/`;

  ollamaServer = createServer((request, response) => { void handleOllama(request, response).catch(error => json(response, 500, { error: error.message })); });
  const ollamaPort = await listen(ollamaServer);
  const appPort = await freePort();
  appUrl = `http://127.0.0.1:${appPort}`;

  child = spawn(process.execPath, [join(root, "server.mjs")], {
    cwd: root,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      DOT_PET_HOST: "127.0.0.1",
      DOT_PET_PORT: String(appPort),
      DOT_PET_AUTH_CONFIG: authPath,
      DOT_PET_INITIAL_USERNAME: username,
      DOT_PET_INITIAL_PASSWORD: password,
      DOT_PET_OLLAMA_URL: `http://127.0.0.1:${ollamaPort}`,
      DOT_PET_MODEL: "smoke:latest",
      DOT_PET_FALLBACK_MODEL: "smoke:latest",
      DOT_PET_OLLAMA_SEPARATE_MACHINE: "1",
      DOT_PET_VISION_MODEL: "",
      DOT_PET_NUM_CTX: "8192",
      DOT_PET_BROWSER_PROFILE: browserProfile
    }
  });
  child.stdout.on("data", chunk => { childOutput = (childOutput + chunk.toString()).slice(-4000); });
  child.stderr.on("data", chunk => { childOutput = (childOutput + chunk.toString()).slice(-4000); });
  childExitPromise = new Promise(resolvePromise => child.once("exit", (code, signal) => resolvePromise({ code, signal })));
  await waitUntil(async () => {
    const response = await fetch(`${appUrl}/`);
    return response.ok;
  }, "等待隔离 Dot-pet 服务");

  const chromeCandidates = [
    process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
    process.env["PROGRAMFILES(X86)"] && join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe"),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")
  ].filter(Boolean);
  const chromeExecutable = chromeCandidates.find(candidate => existsSync(candidate));
  if (!chromeExecutable) throw new Error("找不到 Chrome，无法运行隔离 UI 验收。");
  uiChrome = spawn(chromeExecutable, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${uiBrowserProfile}`, "--no-first-run", "--no-default-browser-check", appUrl], { windowsHide: true, stdio: "ignore" });
  await waitUntil(async () => {
    try { await readFile(join(uiBrowserProfile, "DevToolsActivePort"), "utf8"); return true; } catch { return false; }
  }, "等待隔离 Dot-pet UI 浏览器");
  await waitUntil(async () => await uiEvaluate("document.readyState === 'complete'"), "等待 Dot-pet 页面加载");
  await waitUntil(async () => await uiEvaluate("document.querySelector('#access-dialog')?.open === true"), "等待临时账号登录框");
  const loginScript = `(() => { const username=document.querySelector('#access-username'); const password=document.querySelector('#access-password'); username.value=${JSON.stringify(username)}; password.value=${JSON.stringify(password)}; document.querySelector('#access-form').requestSubmit(); return true; })()`;
  await uiEvaluate(loginScript);
  await waitUntil(async () => await uiEvaluate("document.querySelector('#access-dialog')?.open === false && document.querySelector('#connection-status')?.textContent.includes('已连接本机')"), "等待临时账号登录完成", 20_000);
  const sendScript = `(() => { const input=document.querySelector('#chat-input'); input.value=${JSON.stringify(prompt)}; input.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#chat-form').requestSubmit(); return true; })()`;
  await uiEvaluate(sendScript);

  const fillApproval = await waitUntil(async () => {
    const state = await uiEvaluate("({open:document.querySelector('#desktop-approval-dialog')?.open===true,details:document.querySelector('#desktop-approval-details')?.innerText||''})");
    return state.open && state.details.includes("填写网页输入框") ? state.details : false;
  }, "等待 Dot-pet 页面显示填写确认");
  if (!fillApproval.includes(fixtureUrl) || !fillApproval.includes("Message") || !fillApproval.includes("dotpet-smoke")) throw new Error("真实确认弹窗没有准确展示网页、目标输入框和完整写入内容。");
  await uiEvaluate("document.querySelector('#desktop-approval-allow').click()");

  const clickApproval = await waitUntil(async () => {
    const state = await uiEvaluate("({open:document.querySelector('#desktop-approval-dialog')?.open===true,details:document.querySelector('#desktop-approval-details')?.innerText||''})");
    return state.open && state.details.includes("点击网页链接或按钮") ? state.details : false;
  }, "等待 Dot-pet 页面显示点击确认");
  if (!clickApproval.includes(fixtureUrl) || !clickApproval.includes("Commit")) throw new Error("真实确认弹窗没有准确展示网页和待点击按钮。");
  await uiEvaluate("document.querySelector('#desktop-approval-allow').click()");

  const answer = await waitUntil(async () => await uiEvaluate("Array.from(document.querySelectorAll('.message--pet:not(.message--pending) .message-content')).map(node=>node.innerText).find(text=>text.includes('committed: dotpet-smoke')) || ''"), "等待页面展示最终答复", 30_000);
  await waitUntil(async () => await uiEvaluate("(()=>{const button=document.querySelector('#send-button');return button?.disabled===false&&button?.dataset.busy==='false'&&button?.getAttribute('aria-label')==='发送消息'})()"), "确认最终答复完成后发送键已恢复");
  await uiEvaluate("(()=>{const input=document.querySelector('#chat-input');input.value='请看一下电脑屏幕上的提示';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();return true})()");
  const screenshotRefusal = await waitUntil(async () => await uiEvaluate("Array.from(document.querySelectorAll('.message--pet:not(.message--pending) .message-content')).map(node=>node.innerText).find(text=>text.includes('没有配置 DOT_PET_VISION_MODEL')) || ''"), "确认没有视觉模型时截图会在捕获前被拒绝", 30_000);
  if (!screenshotRefusal.includes("未捕获")) throw new Error("截图保护没有明确说明未捕获桌面画面。");
  await waitUntil(async () => await uiEvaluate("(()=>{const button=document.querySelector('#send-button');return button?.disabled===false&&button?.dataset.busy==='false'&&button?.getAttribute('aria-label')==='发送消息'})()"), "确认截图请求被拒绝后发送键已恢复");
  await uiEvaluate("(()=>{const recoveryId='stale-resume-state';const assistantMessageId='stale-resume-answer';turnInProgress=true;responseFinishing=false;activeTurnId=recoveryId;activeTurnRecovery={id:recoveryId,sessionId:activeSession.id,assistantMessageId,pendingArticle:null,controller:null};sendButton.disabled=false;sendButton.dataset.busy='true';sendButton.setAttribute('aria-label','停止生成');composerStatus.textContent='正在停止当前回复…';window.dispatchEvent(new PageTransitionEvent('pageshow'));return true})()");
  if (!await uiEvaluate("(()=>turnInProgress&&sendButton.dataset.busy==='true')()")) throw new Error("没有保存本轮助手回复时，不应提前清理正在进行的状态。");
  await uiEvaluate("(()=>{activeSession.messages.push({id:'stale-resume-answer',role:'assistant',text:'已经完成的回复'});window.dispatchEvent(new PageTransitionEvent('pageshow'));return true})()");
  await waitUntil(async () => await uiEvaluate("(()=>{const button=document.querySelector('#send-button');return button?.disabled===false&&button?.dataset.busy==='false'&&button?.getAttribute('aria-label')==='发送消息'&&!document.querySelector('.message--pending')})()"), "确认页面恢复时会清除已完成回复的停止状态");
  await uiEvaluate("(()=>{const id='server-poll-recovery';const assistantId='server-saved-answer';window.__recoveryPollTestFetch=window.fetch;window.fetch=(input,...args)=>String(input).includes('/api/sessions')?Promise.resolve(new Response(JSON.stringify({sessions:[{...activeSession,messages:[...activeSession.messages,{id:assistantId,role:'assistant',text:'服务器已保存的答复',time:Date.now()}]}]}),{status:200,headers:{'Content-Type':'application/json'}})):window.__recoveryPollTestFetch(input,...args);turnInProgress=true;responseFinishing=false;activeTurnId=id;activeTurnRecovery={id,sessionId:activeSession.id,assistantMessageId:assistantId,pendingArticle:null,controller:null};sendButton.disabled=false;sendButton.dataset.busy='true';sendButton.setAttribute('aria-label','停止生成');startActiveTurnRecoveryPolling();return true})()");
  await waitUntil(async () => await uiEvaluate("(()=>{const button=document.querySelector('#send-button');return button?.disabled===false&&button?.dataset.busy==='false'&&button?.getAttribute('aria-label')==='发送消息'})()"), "确认服务器已保存答复时轮询会恢复发送键");
  await uiEvaluate("(()=>{window.fetch=window.__recoveryPollTestFetch;delete window.__recoveryPollTestFetch;return true})()");
  await delay(300);
  await uiEvaluate("(()=>{window.__stopWatchdogSync=syncSessions;syncSessions=async()=>{};const id='stop-watchdog-state';requestController=new AbortController();turnInProgress=true;responseFinishing=false;activeTurnId=id;activeTurnRecovery={id,sessionId:activeSession.id,assistantMessageId:'no-saved-answer',pendingArticle:null,controller:requestController};sendButton.disabled=false;sendButton.dataset.busy='true';sendButton.setAttribute('aria-label','停止生成');stopCurrentTurn();return true})()");
  try { await waitUntil(async () => await uiEvaluate("(()=>{const button=document.querySelector('#send-button');return button?.disabled===false&&button?.dataset.busy==='false'&&button?.getAttribute('aria-label')==='发送消息'&&composerStatus.textContent.includes('已停止')})()"), "确认停止事件丢失时看门狗会恢复发送键", 5000); }
  catch (error) { throw new Error(`${error.message} 状态=${JSON.stringify(await uiEvaluate("(()=>({inProgress:turnInProgress,id:activeTurnId,finishing:responseFinishing,busy:sendButton.dataset.busy,disabled:sendButton.disabled,label:sendButton.getAttribute('aria-label'),status:composerStatus.textContent,timer:stopRecoveryTimer}))()"))}`); }
  await uiEvaluate("(()=>{syncSessions=window.__stopWatchdogSync;delete window.__stopWatchdogSync;return true})()");
  const subagentUi = await uiEvaluate("(()=>{agentTasks=[{id:'task-ui-smoke',goal:'协同测试',status:'completed',subagents:[{id:'sub-ui-smoke',role:'researcher',goal:'查找并核对证据',status:'completed',summary:'找到两项可复核来源'}]}];renderAgentTaskList();return document.querySelector('.agent-task-subagent')?.innerText||''})()");
  if (!subagentUi.includes('研究 · 已完成') || !subagentUi.includes('查找并核对证据') || !subagentUi.includes('找到两项可复核来源')) throw new Error("后台任务面板没有显示子智能体角色、状态和结果摘要。");
  const subagentStop = await uiEvaluate("(()=>{agentTasks=[{id:'task-ui-smoke',goal:'协同测试',status:'running',subagents:[{id:'sub-ui-smoke',role:'reviewer',goal:'独立复核结果',status:'running'}]}];renderAgentTaskList();return document.querySelector('.agent-task-subagent button')?.textContent||''})()");
  if (subagentStop !== "停止此子任务") throw new Error("后台任务面板没有为运行中的子智能体提供单独停止按钮。");
  await uiEvaluate("(()=>{agentTasks=[];renderAgentTaskList();return true})()");
  if (!toolsIssued.includes("browser_navigate") || !toolsIssued.includes("browser_observe") || !toolsIssued.includes("browser_set_text") || !toolsIssued.includes("browser_click") || !toolsIssued.includes("capture_desktop_screen")) throw new Error("模拟 Ollama 未走完预期浏览器/安全截图工具链。");
  await waitUntil(async () => committedValue === "dotpet-smoke", "核对本地网页收到的提交内容");
  const stored = await readFile(join(authDirectory, "sessions.json"), "utf8");
  if (!stored.includes("dotpet-smoke") || !stored.includes("committed: dotpet-smoke")) throw new Error("隔离聊天记录没有持久化验收回复。");

  console.log(JSON.stringify({
    ok: true,
    path: "Dot-pet UI login → /api/chat → Ollama tool calls → isolated Chrome → real approval modal → persisted reply",
    toolsIssued,
    approvals: ["browser_set_text modal showed exact URL/target/text", "browser_click modal showed exact URL/target"],
    exactApprovedText: "dotpet-smoke",
    answer
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message, toolsIssued, toolArguments, mockTrace, childOutput }, null, 2));
  process.exitCode = 1;
} finally {
  browserClosed = await closeChromeProfile(browserProfile);
  uiBrowserClosed = await closeChromeProfile(uiBrowserProfile);
  if (child && child.exitCode === null) {
    child.kill();
    await Promise.race([delay(2500), childExitPromise]);
  }
  await closeServer(fixtureServer);
  await closeServer(ollamaServer);
  const resolvedTemp = resolve(tempRoot);
  if (!resolvedTemp.startsWith(resolve(tmpdir()) + "\\") || !resolvedTemp.split(/[\\/]/).at(-1).startsWith("dotpet-browser-chat-smoke-")) throw new Error("临时目录路径校验失败；未清理该目录。");
  if (browserClosed && uiBrowserClosed) {
    try { await rm(resolvedTemp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
    catch (error) { console.error(`隔离临时目录清理失败：${error.message}`); }
  } else console.error(`隔离 Chrome 尚未确认退出，保留临时目录供安全清理：${resolvedTemp}`);
}
