import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AgentTaskStore } from "../agent-task-store.mjs";
import { agentToolSignature, createUncertainToolGuard } from "../agent-tool-safety.mjs";

const tempRoot = await mkdtemp(join(tmpdir(), "dotpet-agent-recovery-smoke-"));
const storePath = join(tempRoot, "agent-tasks.json");
const taskId = "t0123456789ab";
const signature = "a".repeat(64);

try {
  await writeFile(storePath, JSON.stringify({ version: 1, tasks: [{
    id: taskId, goal: "restart recovery fixture", status: "running", createdAt: Date.now(), updatedAt: Date.now(),
    steps: [{ id: "s1", title: "Interrupted action", goal: "fixture", acceptance: "fixture", status: "running", attempts: 1, evidence: [], inFlightTool: { name: "browser_click", signature, startedAt: Date.now() } }],
    subagents: [], events: []
  }] }), "utf8");

  const store = new AgentTaskStore(storePath);
  await store.init();
  let task = store.get(taskId);
  const recovered = task?.steps?.[0];
  if (task?.status !== "paused" || recovered?.status !== "pending" || recovered.inFlightTool !== null || recovered.uncertainToolCalls?.[0]?.signature !== signature) {
    throw new Error("服务重启没有把未确认的工具调用转成持久的不确定操作记录。");
  }
  if (!task.events.some(event => event.message.includes("未记录结果"))) throw new Error("服务重启事件没有提示结果不明的操作。");

  task = await store.resume(taskId);
  if (task?.status !== "queued" || task.steps[0].uncertainToolCalls?.[0]?.name !== "browser_click") throw new Error("继续任务时未保留操作重放保护记录。");
  const persisted = JSON.parse(await readFile(storePath, "utf8")).tasks.find(item => item.id === taskId);
  if (persisted?.steps?.[0]?.uncertainToolCalls?.[0]?.signature !== signature) throw new Error("重启后的操作保护记录未持久化。");

  const clickArgs = { title: "Browser", text: "Send" };
  const guard = createUncertainToolGuard([{ name: "browser_click", signature: agentToolSignature("browser_click", clickArgs) }]);
  if (!guard.blocks("browser_click", clickArgs)) throw new Error("中断前已启动的同参数浏览器点击没有被拦截。");
  if (guard.blocks("browser_click", { ...clickArgs, text: "Cancel" })) throw new Error("操作重放保护错误地拦截了不同参数的操作。");
  guard.observe("browser_observe", false);
  if (!guard.blocks("browser_click", clickArgs)) throw new Error("失败的只读观察错误地解除了操作重放保护。");
  guard.observe("browser_observe", true);
  if (guard.blocks("browser_click", clickArgs)) throw new Error("成功的只读观察后仍无法继续判断后续动作。");

  console.log(JSON.stringify({ ok: true, path: "interrupted running tool → paused task with uncertain action → resume retains replay guard → exact duplicate blocked until successful read-only observation", taskStatus: task.status, guardedTool: persisted.steps[0].uncertainToolCalls[0].name }, null, 2));
} finally {
  const resolved = resolve(tempRoot);
  if (!resolved.startsWith(resolve(tmpdir()) + "\\") || !resolved.split(/[\\/]/).at(-1).startsWith("dotpet-agent-recovery-smoke-")) throw new Error("临时目录路径校验失败；未清理该目录。");
  await rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
