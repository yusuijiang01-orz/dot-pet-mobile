import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tempRoot = await mkdtemp(join(tmpdir(), "dotpet-agent-task-smoke-"));
const authPath = join(tempRoot, "auth.json");
const username = "task-smoke-user";
const password = "temporary-task-smoke-password";
const goal = "检查 Dot-pet 项目文件，确认 server.mjs 存在，并给出验收结果。";
let ollamaServer;
let child;
let childExitPromise;
let childOutput = "";
const modelCalls = [];
let activeSubagents = 0;
let maxConcurrentSubagents = 0;
let injectedFirstAcceptanceFailure = false;
let missingEvidenceFeedbackObserved = false;
let slowSubagentStarted = false;
let slowSubagentCancellationAttempted = false;
let slowSubagentAbortObserved = false;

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

function toolCall(name, args) {
  return { function: { name, arguments: JSON.stringify(args) } };
}

async function handleOllama(request, response) {
  if (request.method === "GET" && request.url === "/api/tags") return json(response, 200, { models: [{ name: "task-smoke:latest" }] });
  if (request.method !== "POST" || request.url !== "/api/chat") return json(response, 404, { error: "not found" });
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const messages = body.messages || [];
  const tools = (body.tools || []).map(item => item.function?.name);
  const last = messages.at(-1);
  modelCalls.push({ tools, lastRole: last?.role, lastTool: last?.tool_name || "", lastContent: String(last?.content || "").slice(0, 1200) });

  if (tools.includes("provide_agent_plan")) {
    return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "", tool_calls: [toolCall("provide_agent_plan", {
      title: "并行研究与项目验收",
      steps: [
        { title: "并行研究与项目检查", goal: "并行查找 Dot-pet 桌面自动化工具资料并检查项目文件。", acceptance: "两项独立子任务都返回结论，且工具结果包含 server.mjs。" },
        { title: "复核服务文件", goal: "用项目文件清单再次确认 server.mjs 是否存在。", acceptance: "工具结果的文件清单包含 server.mjs。" },
        { title: "最终核对", goal: "检查项目清单并总结证据。", acceptance: "工具结果中能找到 server.mjs。" }
      ]
    })] } });
  }
  if (tools.includes("report_step_acceptance")) {
    const evidencePresent = last?.role === "user" && last.content.includes("成功工具证据") && (last.content.includes("list_project_files") || last.content.includes("delegate_subagent"));
    if (!injectedFirstAcceptanceFailure && last?.content.includes("步骤：并行查找 Dot-pet 桌面自动化工具资料并检查项目文件。")) {
      injectedFirstAcceptanceFailure = true;
      return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "", tool_calls: [toolCall("report_step_acceptance", {
        accepted: true,
        evidence: [],
        reason: "验收标准已全部满足。"
      })] } });
    }
    return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "", tool_calls: [toolCall("report_step_acceptance", {
      accepted: evidencePresent,
      evidence: evidencePresent ? [last.content.includes("list_project_files") ? "list_project_files 的工具结果包含 server.mjs" : "两个独立子智能体均返回研究结论"] : [],
      reason: evidencePresent ? "独立验收在工具证据中找到目标文件。" : "工具证据没有证明目标文件存在。"
    })] } });
  }
  if (last?.role === "user" && last.content.includes("你的独立子任务")) {
    activeSubagents += 1;
    maxConcurrentSubagents = Math.max(maxConcurrentSubagents, activeSubagents);
    if (last.content.includes("研究可访问的桌面自动化能力") && !slowSubagentCancellationAttempted) {
      slowSubagentStarted = true;
      await Promise.race([delay(10_000), new Promise(resolvePromise => response.once("close", resolvePromise))]);
      if (response.destroyed) {
        slowSubagentCancellationAttempted = true;
        slowSubagentAbortObserved = true;
        activeSubagents -= 1;
        return;
      }
    }
    await delay(250);
    activeSubagents -= 1;
    return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "只读子任务已完成：整理了独立结论和可复核范围。" } });
  }
  if (tools.includes("delegate_subagent") && last?.role === "user" && last.content.includes("当前步骤：并行研究与项目检查") && !messages.some(item => item.role === "tool")) {
    if (last.content.includes("你判定通过但没有提供 evidence")) missingEvidenceFeedbackObserved = true;
    return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "", tool_calls: [
      toolCall("delegate_subagent", { role: "researcher", goal: "研究可访问的桌面自动化能力并总结边界。" }),
      toolCall("delegate_subagent", { role: "reviewer", goal: "独立复核桌面工具能力与风险边界。" })
    ] } });
  }
  if (last?.role === "tool" && last.tool_name === "delegate_subagent") {
    return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "两项独立子任务均已完成，结果已汇总。" } });
  }
  if (tools.includes("list_project_files") && !messages.some(item => item.role === "tool")) {
    return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "", tool_calls: [toolCall("list_project_files", { query: "server.mjs" })] } });
  }
  if (last?.role === "tool" && last.tool_name === "list_project_files") {
    let result;
    try { result = JSON.parse(last.content); } catch { result = null; }
    const found = Array.isArray(result?.files) && result.files.some(path => path.endsWith("server.mjs"));
    return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: found ? "已从项目文件清单确认 server.mjs 存在。" : "项目文件清单未找到 server.mjs。" } });
  }
  return json(response, 200, { model: "task-smoke:latest", done: true, message: { role: "assistant", content: "测试模型收到了未预期的请求。" } });
}

async function waitUntil(check, label, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch {}
    await delay(150);
  }
  throw new Error(`${label}超时。`);
}

async function requestJson(url, token, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
    signal: AbortSignal.timeout(10_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status} ${url}`);
  return data;
}

try {
  ollamaServer = createServer((request, response) => { void handleOllama(request, response).catch(error => json(response, 500, { error: error.message })); });
  const ollamaPort = await listen(ollamaServer);
  const appPort = await freePort();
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
      DOT_PET_MODEL: "task-smoke:latest",
      DOT_PET_FALLBACK_MODEL: "task-smoke:latest",
      DOT_PET_OLLAMA_SEPARATE_MACHINE: "1",
      DOT_PET_NUM_CTX: "8192",
      DOT_PET_AGENT_PARALLEL_SUBAGENTS: "1"
    }
  });
  child.stdout.on("data", chunk => { childOutput = (childOutput + chunk.toString()).slice(-4000); });
  child.stderr.on("data", chunk => { childOutput = (childOutput + chunk.toString()).slice(-4000); });
  childExitPromise = new Promise(resolvePromise => child.once("exit", (code, signal) => resolvePromise({ code, signal })));
  await waitUntil(async () => (await fetch(`${appUrl}/`)).ok, "等待隔离 Dot-pet 服务", 15_000);
  const login = await requestJson(`${appUrl}/api/login`, "", { method: "POST", body: JSON.stringify({ username, password, remember: false }) });
  const created = await requestJson(`${appUrl}/api/agent/tasks`, login.token, { method: "POST", body: JSON.stringify({ goal }) });
  const taskId = created.task?.id;
  if (!taskId) throw new Error("任务接口没有返回任务编号。");
  const firstSubagent = await waitUntil(async () => {
    const data = await requestJson(`${appUrl}/api/agent/tasks/${taskId}`, login.token);
    return data.task?.subagents?.find(item => item.status === "running" && item.goal.includes("研究可访问的桌面自动化能力")) || false;
  }, "等待可单独停止的研究子智能体", 30_000);
  await waitUntil(async () => slowSubagentStarted, "等待研究子智能体实际进入模型调用", 10_000);
  const stopped = await requestJson(`${appUrl}/api/agent/tasks/${taskId}/subagents/${firstSubagent.id}/cancel`, login.token, { method: "POST" });
  if (!["stopping", "stopped"].includes(stopped.task?.subagents?.find(item => item.id === firstSubagent.id)?.status)) throw new Error("单独停止请求没有设置子任务停止状态。");
  const result = await waitUntil(async () => {
    const data = await requestJson(`${appUrl}/api/agent/tasks/${taskId}`, login.token);
    return ["completed", "failed", "cancelled"].includes(data.task?.status) ? data.task : false;
  }, "等待后台计划、工具执行和验收", 60_000);
  if (result.status !== "completed") throw new Error(`后台任务最终状态为 ${result.status}。`);
  const step = result.steps?.[0];
  const delegationEvidence = step?.evidence?.filter(item => item.tool === "delegate_subagent") || [];
  const successfulDelegations = delegationEvidence.filter(item => item.ok).length;
  if (step?.status !== "completed" || step.attempts !== 2 || delegationEvidence.length !== 4 || successfulDelegations !== 3) throw new Error(`首次验收失败后，主智能体未在单独取消一个子任务后完成第二次并行修正（status=${step?.status}, attempts=${step?.attempts}, delegationCalls=${delegationEvidence.length}, successfulDelegations=${successfulDelegations}）。`);
  if (!step.evidence.some(item => item.attempt === 1) || !step.evidence.some(item => item.attempt === 2) || !result.events?.some(event => event.message.includes("有限自我修正"))) throw new Error("自我修正轮次没有带编号持久记录。");
  if (maxConcurrentSubagents !== 2) throw new Error(`子智能体并发验收失败，最大并发数为 ${maxConcurrentSubagents}。`);
  if (!step.acceptanceEvidence?.some(item => item.includes("子智能体")) || !step.acceptanceReason?.includes("找到")) throw new Error("独立验收没有依据子智能体结果返回证据。");
  if (result.subagents?.length !== 4 || result.subagents.filter(item => item.status === "stopped").length !== 1 || result.subagents.filter(item => item.status === "completed").length !== 3 || result.subagents.some(item => !item.summary || !item.role || !item.goal)) throw new Error("后台任务没有正确持久化已停止及已完成的子智能体状态和结论。");
  if (!slowSubagentAbortObserved) throw new Error("取消单个子任务后，没有观察到对应模型请求实际中止。");
  if (!missingEvidenceFeedbackObserved) throw new Error("验收模型给出通过结论但漏填 evidence 后，未将格式缺陷明确反馈给修正轮。");
  if (!result.steps?.slice(1).every(item => item.status === "completed" && item.evidence?.some(entry => entry.tool === "list_project_files" && entry.ok && entry.summary.includes("server.mjs")))) throw new Error("后续步骤缺少来自项目文件工具的成功证据。");
  const stored = JSON.parse(await readFile(join(tempRoot, "agent-tasks.json"), "utf8"));
  const persisted = stored.tasks?.find(item => item.id === taskId);
  if (persisted?.status !== "completed" || persisted.steps?.[0]?.status !== "completed" || persisted.subagents?.length !== 4 || persisted.subagents.filter(item => item.status === "stopped").length !== 1 || persisted.subagents.filter(item => item.status === "completed").length !== 3) throw new Error("任务完成状态或子智能体状态没有持久化到临时存储。");
  if (modelCalls.length < 8 || !modelCalls.some(call => call.tools.includes("provide_agent_plan")) || !modelCalls.some(call => call.tools.includes("delegate_subagent")) || !modelCalls.some(call => call.tools.includes("list_project_files")) || !modelCalls.some(call => call.tools.includes("report_step_acceptance"))) throw new Error("模型规划、子智能体、项目工具或独立验收阶段缺失。");
  console.log(JSON.stringify({ ok: true, path: "authenticated task API → parallel child execution → individual child cancellation aborts model request → bounded self-correction → persisted child states → project checks → evidence review", taskId, status: result.status, stepStatus: step.status, firstStepAttempts: step.attempts, parallelSubagents: maxConcurrentSubagents, childRequestAborted: slowSubagentAbortObserved, subagentStatuses: result.subagents.map(item => `${item.role}:${item.status}`), evidence: step.acceptanceEvidence, reason: step.acceptanceReason }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message, childOutput, modelCalls }, null, 2));
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    child.kill();
    await Promise.race([delay(2500), childExitPromise]);
  }
  await closeServer(ollamaServer);
  const resolvedTemp = resolve(tempRoot);
  if (!resolvedTemp.startsWith(resolve(tmpdir()) + "\\") || !resolvedTemp.split(/[\\/]/).at(-1).startsWith("dotpet-agent-task-smoke-")) throw new Error("临时目录路径校验失败；未清理该目录。");
  await rm(resolvedTemp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
