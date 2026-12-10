import { readFile, writeFile, rename, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const invalid = message => Object.assign(new Error(message), { status: 400 });

function protectKey(value, decrypt = false) {
  if (process.platform !== "win32") return Promise.reject(new Error("API 密钥只能在 Windows 上安全保存。"));
  const script = decrypt
    ? '$s=[Console]::In.ReadToEnd(); Add-Type -AssemblyName System.Security; $b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($s),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))'
    : '$s=[Console]::In.ReadToEnd(); Add-Type -AssemblyName System.Security; $b=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($s),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($b))';
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"]
    });
    let output = "", failed = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; if (output.length > 16_384) { failed = true; child.kill(); } });
    child.once("error", () => reject(new Error("无法启动 Windows 密钥保护服务。")));
    child.once("close", code => code === 0 && !failed && output ? resolve(output) : reject(new Error("API 密钥保护或读取失败。")));
    child.stdin.on("error", () => {});
    child.stdin.end(value, "utf8");
  });
}

export function createModelStore(file, localModel) {
  const local = { id: "ollama", name: "Ollama", model: localModel, enabled: true };
  let queue = Promise.resolve(), cached = null;
  async function read() {
    let signature = "missing";
    try { const info = await stat(file); signature = info.size + ":" + info.mtimeMs; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (cached?.signature === signature) return cached.state;
    if (signature === "missing") {
      const state = { revision: "initial", selection: "auto", models: [local] };
      cached = { signature, state };
      return state;
    }
    const saved = JSON.parse(await readFile(file, "utf8"));
    const models = await Promise.all(saved.models.map(async model => {
      const { protectedKey, ...profile } = model;
      return protectedKey ? { ...profile, key: await protectKey(protectedKey, true) } : profile;
    }));
    const state = { ...saved, models };
    cached = { signature, state };
    return state;
  }
  const publicView = state => ({ ...state, models: state.models.map(({ key, protectedKey, ...model }) => ({ ...model, hasKey: Boolean(key || protectedKey) })) });
  function save(input) {
    const work = queue.then(async () => {
      const old = await read();
      if (input?.revision !== old.revision) throw Object.assign(new Error("模型设置已在其他页面更改，请关闭后重新打开。"), { status: 409 });
      if (!Array.isArray(input.models) || !input.models.length || input.models.length > 32) throw invalid("请保留 1 至 32 个模型。");
      const seen = new Set();
      const models = input.models.map(row => {
        if (!row || typeof row.id !== "string" || seen.has(row.id) || typeof row.enabled !== "boolean") throw invalid("模型列表无效。");
        seen.add(row.id);
        if (row.id === "ollama") return { ...local, enabled: row.enabled };
        if (row.id === "auto" || !/^[a-z0-9-]{1,64}$/i.test(row.id)) throw invalid("模型编号无效。");
        const text = (v, max) => typeof v === "string" && v.trim().length <= max && !/[\x00-\x1f\x7f]/.test(v) ? v.trim() : "";
        const name = text(row.name, 80), model = text(row.model, 200);
        if (!name || !model) throw invalid("请填写显示名称和请求模型。");
        let url;
        try { url = new URL(text(row.baseUrl, 2048)); } catch { throw invalid("请输入完整的 API 基础地址，例如 https://api.example.com/v1。"); }
        const localHttp = url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
        if ((!localHttp && url.protocol !== "https:") || url.username || url.password || url.hash || url.search) throw invalid("API 地址需要 HTTPS，本机回环地址也可以使用 HTTP。");
        const baseUrl = url.href.replace(/\/+$/, "");
        if (baseUrl.endsWith("/chat/completions")) throw invalid("请填写基础地址，去掉末尾的 /chat/completions。");
        const previous = old.models.find(m => m.id === row.id);
        if (row.key !== undefined && (!text(row.key, 4096) || !/^[\x21-\x7e]+$/.test(row.key))) throw invalid("API Key 格式无效。");
        if (previous?.key && previous.baseUrl !== baseUrl && row.key === undefined && !row.clearKey) throw invalid("修改 API 地址后请重新输入密钥，或清除原密钥。");
        const key = row.key ?? (row.clearKey ? "" : previous?.key || "");
        return { id: row.id, enabled: row.enabled, name, model, baseUrl, key };
      });
      if (!seen.has("ollama") || !models.some(m => m.enabled)) throw invalid("请保留本机 Ollama，并至少启用一个模型。");
      if (input.selection !== "auto" && !models.some(m => m.enabled && m.id === input.selection)) throw invalid("请选择已启用的模型。");
      const state = { revision: randomUUID(), selection: input.selection, models };
      const protectedModels = await Promise.all(models.map(async ({ key, ...model }) => ({
        ...model, ...(key ? { protectedKey: await protectKey(key) } : {})
      })));
      const persisted = { ...state, models: protectedModels };
      const tmp = file + "." + randomUUID() + ".tmp";
      try {
        await writeFile(tmp, JSON.stringify(persisted), { mode: 0o600, flag: "wx" });
        await rename(tmp, file);
      } finally { await rm(tmp, { force: true }).catch(() => {}); }
      const info = await stat(file);
      cached = { signature: info.size + ":" + info.mtimeMs, state };
      return publicView(state);
    });
    queue = work.catch(() => {});
    return work;
  }
  return { read, save, publicView };
}

export function candidates(state) {
  return state.models.filter(m => m.enabled && (state.selection === "auto" || state.selection === m.id));
}

export async function runWithModels(models, signal, attempt, canRetry, onSwitch) {
  for (const [index, model] of models.entries()) {
    signal.throwIfAborted();
    // Reserve time for the next provider if this one never responds.
    const attemptSignal = index + 1 < models.length
      ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : signal;
    try { return await attempt(model, attemptSignal); }
    catch (error) {
      signal.throwIfAborted();
      if (!canRetry() || index === models.length - 1) throw error;
      onSwitch(models[index + 1]);
    }
  }
  throw new Error("没有可用的聊天模型。");
}

export async function runCompatibleChat(profile, context, instruction, tools, callTool, signal) {
  const messages = [{ role: "system", content: instruction }, ...context];
  const headers = { "Content-Type": "application/json" };
  if (profile.key) headers.Authorization = "Bearer " + profile.key;
  const allowed = new Set(tools.map(t => t.function.name));
  for (let round = 0; round < 8; round++) {
    const res = await fetch(profile.baseUrl + "/chat/completions", {
      method: "POST", headers, signal, redirect: "error",
      body: JSON.stringify({ model: profile.model, messages, stream: false, ...(tools.length ? { tools } : {}) })
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(profile.name + " 请求失败（HTTP " + res.status + "）。请检查接口地址、密钥和模型。");
    }
    const msg = (await res.json()).choices?.[0]?.message;
    if (!msg?.tool_calls?.length) {
      if (typeof msg?.content !== "string" || !msg.content.trim()) throw new Error(profile.name + " 没有返回答复。");
      return { assistantReply: msg.content, finalPart: {}, webSearch: null };
    }
    const calls = msg.tool_calls;
    if (!Array.isArray(calls) || calls.length > 12 || calls.some(c => !c?.id || !allowed.has(c.function?.name))) throw new Error("模型请求了当前不可用的工具。");
    messages.push({ role: "assistant", content: msg.content || null, tool_calls: calls });
    for (const call of calls) {
      signal.throwIfAborted();
      const args = JSON.parse(call.function.arguments || "{}");
      const result = await callTool(call.function.name, args);
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result.ok ? result.data : { error: result.error }) });
    }
  }
  throw new Error("本轮工具调用已达到上限。");
}
