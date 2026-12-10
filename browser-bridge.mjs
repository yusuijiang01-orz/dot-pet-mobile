import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

let launchPromise = null;
let browserProcess = null;
let nextCommandId = 1;

function chromePath() {
  const roots = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
  for (const root of roots) {
    const candidate = resolve(root, root === process.env.LOCALAPPDATA
      ? "Google/Chrome/Application/chrome.exe"
      : "Google/Chrome/Application/chrome.exe");
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("没有找到 Google Chrome。请安装 Chrome 后重试。");
}

function profilePaths() {
  if (process.env.DOT_PET_BROWSER_PROFILE) {
    const profile = resolve(process.env.DOT_PET_BROWSER_PROFILE);
    return { profile, portFile: join(profile, "DevToolsActivePort") };
  }
  const base = process.env.LOCALAPPDATA || process.env.TEMP;
  if (!base) throw new Error("无法定位 Dot-pet 浏览器配置目录。");
  const profile = join(base, "DotPet", "BrowserProfile");
  return { profile, portFile: join(profile, "DevToolsActivePort") };
}

async function jsonRequest(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(2500) });
  if (!response.ok) throw new Error(`Chrome DevTools 返回 HTTP ${response.status}。`);
  return response.json();
}

async function connectBrowser() {
  const { profile, portFile } = profilePaths();
  await mkdir(profile, { recursive: true });
  try {
    const port = Number((await readFile(portFile, "utf8")).split(/\s+/)[0]);
    if (port > 0 && port < 65536) {
      await jsonRequest(`http://127.0.0.1:${port}/json/version`);
      return port;
    }
  } catch {}

  const executable = chromePath();
  const browserArgs = ["--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"];
  if (process.env.DOT_PET_BROWSER_HEADLESS === "1") browserArgs.unshift("--headless=new");
  browserProcess = spawn(executable, browserArgs, { detached: true, stdio: "ignore", windowsHide: true });
  browserProcess.once("error", () => { browserProcess = null; });
  browserProcess.unref();
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const port = Number((await readFile(portFile, "utf8")).split(/\s+/)[0]);
      if (port > 0 && port < 65536) {
        await jsonRequest(`http://127.0.0.1:${port}/json/version`);
        return port;
      }
    } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 200));
  }
  throw new Error("Chrome 已请求启动，但没有在 12 秒内开放本机 DevTools 接口。");
}

async function getPort() {
  if (launchPromise) return launchPromise;
  launchPromise = connectBrowser().finally(() => { launchPromise = null; });
  return launchPromise;
}

async function currentPage(port) {
  const targets = await jsonRequest(`http://127.0.0.1:${port}/json/list`);
  const pages = targets.filter(target => target.type === "page" && target.webSocketDebuggerUrl);
  const page = pages.find(target => target.url && target.url !== "about:blank") || pages[0];
  if (!page) throw new Error("受控 Chrome 中没有可操作的网页标签。");
  return page;
}

async function cdp(port, method, params = {}) {
  const page = await currentPage(port);
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const id = nextCommandId++;
  try {
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("Chrome DevTools 连接超时。")), 5000);
      socket.addEventListener("open", () => { clearTimeout(timer); resolvePromise(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("无法连接受控 Chrome 标签。")); }, { once: true });
    });
    const result = await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("浏览器操作超过 8 秒。")), 8000);
      socket.addEventListener("message", event => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.id !== id) return;
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message || "Chrome DevTools 命令失败。"));
        else resolvePromise(message.result || {});
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
    return result;
  } finally { try { socket.close(); } catch {} }
}

export async function navigateBrowser(url) {
  const port = await getPort();
  const expectedUrl = new URL(url).href;
  const result = await cdp(port, "Page.navigate", { url });
  if (result.errorText) throw new Error(`Chrome 无法打开网页：${result.errorText}`);
  const deadline = Date.now() + 10_000;
  let state = null;
  while (Date.now() < deadline) {
    try {
      const current = await cdp(port, "Runtime.evaluate", { returnByValue: true, expression: "({title:document.title,url:location.href,readyState:document.readyState})" });
      state = current.result?.value || null;
      if (state?.url === expectedUrl && state.readyState === "complete") break;
    } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250));
  }
  if (state?.url !== expectedUrl || state.readyState !== "complete") {
    throw new Error(`Chrome 没有完成目标网页导航（当前页面：${state?.url || "未知"}）。`);
  }
  return { ok: true, url, title: state?.title || "", profile: "Dot-pet 专用 Chrome 配置" };
}

export async function observeBrowser() {
  const port = await getPort();
  const page = await currentPage(port);
  const result = await cdp(port, "Runtime.evaluate", {
    returnByValue: true,
    awaitPromise: true,
    expression: `(() => {
      const visible = e => { const r=e.getBoundingClientRect(); const s=getComputedStyle(e); return r.width>0 && r.height>0 && s.visibility!=='hidden' && s.display!=='none'; };
      const clean = s => String(s||'').replace(/\\s+/g,' ').trim().slice(0,240);
      return {
        title: document.title,
        url: location.href,
        text: (document.body?.innerText||'').slice(0,12000),
        links: Array.from(document.querySelectorAll('a[href]')).filter(visible).slice(0,60).map(e=>({text:clean(e.innerText||e.getAttribute('aria-label')),url:e.href})).filter(e=>e.text),
        controls: Array.from(document.querySelectorAll('button,[role=button],input,textarea,select')).filter(visible).slice(0,60).map(e=>({tag:e.tagName,type:clean(e.type),text:clean(e.innerText||e.getAttribute('aria-label')),label:clean(e.labels?.[0]?.innerText||e.getAttribute('aria-label')),placeholder:clean(e.getAttribute('placeholder')),href:e.href||'',formMethod:e.form?.method||'',formAction:e.form?.action||''}))
      };
    })()`
  });
  const data = result.result?.value;
  if (!data || typeof data !== "object") throw new Error("Chrome 页面尚未加载出可读取内容。");
  return { ok: true, ...data };
}

export async function clickBrowserText(text, expectedUrl) {
  const port = await getPort();
  const target = JSON.stringify(text);
  const expected = JSON.stringify(expectedUrl);
  const result = await cdp(port, "Runtime.evaluate", {
    returnByValue: true,
    awaitPromise: false,
    expression: `(() => {
      const wanted=${target}; const expectedUrl=${expected};
      if(location.href!==expectedUrl) return {ok:false,error:'当前网页已经变化，请重新查看页面后再决定是否点击。'};
      const clean=e=>String(e.innerText||e.getAttribute('aria-label')||e.value||'').replace(/\\s+/g,' ').trim();
      const nodes=Array.from(document.querySelectorAll('a,button,[role=button],input[type=button],input[type=submit]')).filter(e=>clean(e)===wanted);
      if(nodes.length!==1) return {ok:false,error:nodes.length?'目标文字匹配多个控件，请先查看网页控件。':'没有找到该文字对应的链接或按钮。'};
      nodes[0].click(); return {ok:true,clicked:wanted};
    })()`
  });
  const value = result.result?.value;
  if (!value?.ok) throw new Error(value?.error || "未能点击指定网页控件。");
  return value;
}

export async function setBrowserText(targetText, text, expectedUrl) {
  const port = await getPort();
  const target = JSON.stringify(targetText);
  const value = JSON.stringify(text);
  const expected = JSON.stringify(expectedUrl);
  const result = await cdp(port, "Runtime.evaluate", {
    returnByValue: true,
    awaitPromise: false,
    expression: `(() => {
      const wanted=${target}; const value=${value}; const expectedUrl=${expected};
      if(location.href!==expectedUrl) return {ok:false,error:'当前网页已经变化，请重新查看页面后再决定是否填写。'};
      const label=e=>String(e.getAttribute('aria-label')||e.getAttribute('placeholder')||e.labels?.[0]?.innerText||e.getAttribute('name')||'').replace(/\\s+/g,' ').trim();
      const candidates=Array.from(document.querySelectorAll('input,textarea,[contenteditable="true"]')).filter(e=>label(e)===wanted && e.getAttribute('aria-disabled')!=='true' && !e.disabled && !e.readOnly && !/password|hidden|file|checkbox|radio|submit|button/i.test(e.type||''));
      if(candidates.length!==1) return {ok:false,error:candidates.length?'输入框标签匹配多个，请先查看网页控件。':'没有找到允许填写的普通输入框。'};
      const e=candidates[0];
      if(/password|验证码|安全码|口令|密钥|token|api.?key/i.test([label(e),e.name,e.id].join(' '))) return {ok:false,error:'检测到密码或安全凭据输入框，禁止自动填写。'};
      if(e.isContentEditable) e.textContent=value;
      else { const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set; if(!setter) return {ok:false,error:'无法安全更新此输入框。'}; setter.call(e,value); }
      e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'})); e.dispatchEvent(new Event('change',{bubbles:true}));
      return {ok:true,target:wanted,characters:value.length};
    })()`
  });
  const output = result.result?.value;
  if (!output?.ok) throw new Error(output?.error || "未能向指定网页输入框填写文字。");
  return output;
}
