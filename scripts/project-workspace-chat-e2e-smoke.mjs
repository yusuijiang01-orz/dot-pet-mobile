import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

assert.equal(process.platform, "win32", "project workspace E2E requires Windows");
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tempRoot = await mkdtemp(join(tmpdir(), "dotpet-workspace-chat-e2e-"));
const projectRoot = join(tempRoot, "用户 指定项目");
const authPath = join(tempRoot, "auth.json");
const username = "workspace-e2e-user";
const password = "temporary-workspace-e2e-password";
const projectPath = projectRoot;
const toolCalls = [];
const toolResults = [];
let ollamaServer;
let child;

function listen(server) {
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolvePromise(server.address().port);
    });
  });
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function toolCall(name, args) {
  return { function: { name, arguments: JSON.stringify(args) } };
}

async function handleOllama(request, response) {
  if (request.method === "GET" && request.url === "/api/tags") return json(response, 200, { models: [{ name: "workspace-e2e:latest" }] });
  if (request.method !== "POST" || request.url !== "/api/chat") return json(response, 404, { error: "not found" });
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const last = body.messages?.at(-1);
  const available = new Set((body.tools || []).map(item => item.function?.name));
  if (last?.role === "tool") {
    const previous = last.tool_name;
    toolCalls.push(previous);
    toolResults.push({ name: previous, content: last.content });
    if (previous === "select_project_workspace") return json(response, 200, { model: "workspace-e2e:latest", done: true, message: { role: "assistant", content: "", tool_calls: [toolCall("list_project_files", {})] } });
    if (previous === "list_project_files") return json(response, 200, { model: "workspace-e2e:latest", done: true, message: { role: "assistant", content: "", tool_calls: [toolCall("read_project_file", { path: "README.md" })] } });
    if (previous === "read_project_file") {
      let content = "";
      try { content = JSON.parse(last.content).content || ""; } catch {}
      return json(response, 200, { model: "workspace-e2e:latest", done: true, message: { role: "assistant", content: `已在用户指定项目中读取 README：${content}` } });
    }
  }
  if (!available.has("select_project_workspace")) return json(response, 500, { error: "workspace tool was not exposed" });
  return json(response, 200, { model: "workspace-e2e:latest", done: true, message: { role: "assistant", content: "", tool_calls: [toolCall("select_project_workspace", { path: projectPath })] } });
}

async function waitUntil(check, label, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try { const value = await check(); if (value) return value; } catch {}
    await delay(100);
  }
  throw new Error(`${label} timed out`);
}

try {
  await mkdir(projectRoot, { recursive: true });
  await writeFile(join(projectRoot, "README.md"), "# User-Named Project\nRead from the selected workspace.\n", "utf8");
  await writeFile(join(projectRoot, "private.env"), "SECRET=must-not-be-listed\n", "utf8");
  ollamaServer = createServer((request, response) => { void handleOllama(request, response).catch(error => json(response, 500, { error: error.message })); });
  const ollamaPort = await listen(ollamaServer);
  const probe = createServer();
  const appPort = await listen(probe);
  await new Promise(resolvePromise => probe.close(resolvePromise));
  const appUrl = `http://127.0.0.1:${appPort}`;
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
      DOT_PET_MODEL: "workspace-e2e:latest",
      DOT_PET_FALLBACK_MODEL: "workspace-e2e:latest",
      DOT_PET_OLLAMA_SEPARATE_MACHINE: "1",
      DOT_PET_NUM_CTX: "8192"
    }
  });
  let childOutput = "";
  child.stdout.on("data", chunk => { childOutput = (childOutput + chunk.toString()).slice(-3000); });
  child.stderr.on("data", chunk => { childOutput = (childOutput + chunk.toString()).slice(-3000); });
  await waitUntil(async () => (await fetch(`${appUrl}/`)).ok, "waiting for isolated Dot-pet");
  const loginResponse = await fetch(`${appUrl}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password, remember: false }) });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200, login.error);
  const message = `请检查这个本地项目目录 ${projectPath}，读取 README.md 并告诉我内容。`;
  const response = await fetch(`${appUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${login.token}` },
    body: JSON.stringify({ messages: [{ role: "user", content: message }], mode: "normal", effort: "low" }),
    signal: AbortSignal.timeout(20_000)
  });
  const stream = await response.text();
  if (!response.ok) throw new Error(`chat returned HTTP ${response.status}: ${stream.slice(0, 800)} ${childOutput}`);
  const records = stream.trim().split("\n").map(line => JSON.parse(line));
  const finalAnswer = records.findLast(record => record.done)?.message?.content || "";
  assert.deepEqual(toolCalls, ["select_project_workspace", "list_project_files", "read_project_file"]);
  const selectedWorkspace = JSON.parse(toolResults[0].content);
  const listedWorkspace = JSON.parse(toolResults[1].content);
  assert.equal(selectedWorkspace.root, projectRoot, "the user-specified workspace must be selected");
  assert.equal(listedWorkspace.root, projectRoot, "subsequent project tools must retain the selected workspace");
  assert.match(finalAnswer, /Read from the selected workspace/);
  assert(!toolResults.some(result => result.content.includes("must-not-be-listed")), "non-source secret files must not be exposed");
  assert(listedWorkspace.files.includes("README.md"), "the source file should appear in tool evidence");
  console.log(JSON.stringify({ ok: true, path: "authenticated /api/chat → user-named workspace selection → bounded file listing → relative file read → answer", toolCalls, answer: finalAnswer }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exitCode = 1;
} finally {
  if (child && !child.killed) { child.kill(); await new Promise(resolvePromise => child.once("exit", resolvePromise)); }
  if (ollamaServer?.listening) await new Promise(resolvePromise => ollamaServer.close(resolvePromise));
  await rm(tempRoot, { recursive: true, force: true });
}
