import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { normalizeInteractionAuthorization } from "./interaction-authorization.mjs";

export class AgentTaskStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.tasks = new Map();
    this.controllers = new Map();
    this.subagentControllers = new Map();
    this.writeQueue = Promise.resolve();
    this.pumping = false;
  }

  async init() {
    try {
      const data = JSON.parse(await readFile(this.filePath, "utf8"));
      for (const raw of Array.isArray(data.tasks) ? data.tasks.slice(-30) : []) {
        if (!raw || !/^t[0-9a-f]{12}$/.test(raw.id) || typeof raw.goal !== "string") continue;
        const task = { ...raw, actionAuthorization: normalizeInteractionAuthorization(raw.actionAuthorization), steps: Array.isArray(raw.steps) ? raw.steps.slice(0, 12) : [], subagents: Array.isArray(raw.subagents) ? raw.subagents.slice(-16) : [], events: Array.isArray(raw.events) ? raw.events.slice(-80) : [] };
        if (task.status === "running") {
          task.status = "paused";
          task.pauseRequested = false;
          let uncertainActions = 0;
          task.steps = task.steps.map(step => {
            if (step.status !== "running") return step;
            const inFlight = step.inFlightTool;
            if (!inFlight?.signature || !inFlight?.name) return { ...step, status: "pending", inFlightTool: null };
            uncertainActions += 1;
            const prior = Array.isArray(step.uncertainToolCalls) ? step.uncertainToolCalls : [];
            return { ...step, status: "pending", inFlightTool: null, uncertainToolCalls: [...prior.filter(item => item.signature !== inFlight.signature), inFlight].slice(-6) };
          });
          task.subagents = task.subagents.map(subagent => subagent.status === "running" ? { ...subagent, status: "interrupted", finishedAt: Date.now() } : subagent);
          this.addEvent(task, uncertainActions ? `服务重启，任务已暂停；有 ${uncertainActions} 个操作在中断前开始但未记录结果，继续时会先阻止原样重放。` : "服务重启，任务已暂停；可以继续执行。", "warning");
        } else if (task.status === "cancelling") {
          task.status = "cancelled";
          task.cancelRequested = false;
          task.completedAt = Date.now();
          task.subagents = task.subagents.map(subagent => subagent.status === "running" ? { ...subagent, status: "stopped", finishedAt: Date.now() } : subagent);
          this.addEvent(task, "服务重启时取消流程尚未结束；任务已标记为取消。", "warning");
        }
        this.tasks.set(task.id, task);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await this.persist();
  }

  snapshot(task) {
    if (!task) return null;
    return structuredClone(task);
  }

  list() {
    return [...this.tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30).map(task => this.snapshot(task));
  }

  get(id) { return this.snapshot(this.tasks.get(id)); }

  setSubagentController(taskId, subagentId, controller) {
    const key = `${taskId}:${subagentId}`;
    if (controller) this.subagentControllers.set(key, controller);
    else this.subagentControllers.delete(key);
  }

  async stopSubagent(taskId, subagentId) {
    const task = this.tasks.get(taskId);
    const subagent = task?.subagents?.find(item => item.id === subagentId);
    const controller = this.subagentControllers.get(`${taskId}:${subagentId}`);
    if (!task || task.status !== "running" || subagent?.status !== "running" || !controller || controller.signal.aborted) return null;
    subagent.status = "stopping";
    controller.abort("user-stopped-subagent");
    this.addEvent(task, `已请求停止${subagent.role || "协作"}子智能体：${subagent.goal.slice(0, 160)}`, "warning");
    await this.persist();
    return this.snapshot(task);
  }

  async create(goal, source = "chat", { workspaceRoot = "", actionAuthorization = null } = {}) {
    const text = String(goal || "").trim();
    if (!text || text.length > 4000) throw new Error("任务目标不能为空，且不能超过 4000 字。");
    const now = Date.now();
    const task = { id: `t${randomBytes(6).toString("hex")}`, goal: text, source, actionAuthorization: normalizeInteractionAuthorization(actionAuthorization), ...(workspaceRoot ? { workspaceRoot: String(workspaceRoot).slice(0, 1000) } : {}), status: "queued", createdAt: now, updatedAt: now, startedAt: 0, completedAt: 0, pauseRequested: false, steps: [], subagents: [], events: [] };
    this.addEvent(task, workspaceRoot ? `任务已绑定项目目录：${String(workspaceRoot).slice(0, 800)}；等待本机模型空闲。` : "任务已排队，等待本机模型空闲。", "info");
    this.tasks.set(task.id, task);
    const done = [...this.tasks.values()].filter(item => ["completed", "failed", "cancelled"].includes(item.status)).sort((a, b) => a.updatedAt - b.updatedAt);
    while (this.tasks.size > 30 && done.length) this.tasks.delete(done.shift().id);
    await this.persist();
    return this.snapshot(task);
  }

  addEvent(task, message, level = "info", details = null) {
    task.events ||= [];
    task.events.push({ time: Date.now(), level, message: String(message || "").slice(0, 1200), ...(details ? { details } : {}) });
    task.events = task.events.slice(-80);
    task.updatedAt = Date.now();
  }

  async update(id, patch = {}, event = null) {
    const task = this.tasks.get(id);
    if (!task) return null;
    Object.assign(task, patch, { updatedAt: Date.now() });
    if (event) this.addEvent(task, event.message, event.level, event.details);
    await this.persist();
    return this.snapshot(task);
  }

  async stop(id) {
    const task = this.tasks.get(id);
    if (!task || !["queued", "running"].includes(task.status)) return null;
    task.pauseRequested = true;
    if (task.status === "queued") task.status = "paused";
    this.addEvent(task, "收到停止请求。", "warning");
    this.controllers.get(id)?.abort("user-paused");
    await this.persist();
    return this.snapshot(task);
  }

  async resume(id) {
    const task = this.tasks.get(id);
    if (!task || !["paused", "failed"].includes(task.status)) return null;
    task.status = "queued";
    task.pauseRequested = false;
    let uncertainActions = 0;
    task.steps = task.steps.map(step => {
      let next = step;
      if (step.inFlightTool?.signature && step.inFlightTool?.name) {
        const prior = Array.isArray(step.uncertainToolCalls) ? step.uncertainToolCalls : [];
        next = { ...step, inFlightTool: null, uncertainToolCalls: [...prior.filter(item => item.signature !== step.inFlightTool.signature), step.inFlightTool].slice(-6) };
      }
      if (["running", "interrupted"].includes(next.status)) next = { ...next, status: "pending" };
      else if (next.status === "failed") next = { ...next, status: "pending", attempts: 0 };
      if (next.uncertainToolCalls?.length) uncertainActions += next.uncertainToolCalls.length;
      return next;
    });
    this.addEvent(task, uncertainActions ? `任务已重新排队；${uncertainActions} 个中断时结果不明的操作会先阻止原参数重放，并要求重新检查状态。` : "任务已重新排队。", uncertainActions ? "warning" : "info");
    await this.persist();
    return this.snapshot(task);
  }

  async cancel(id) {
    const task = this.tasks.get(id);
    if (!task || ["completed", "cancelled"].includes(task.status)) return null;
    task.cancelRequested = true;
    if (task.status === "running") {
      task.status = "cancelling";
      this.addEvent(task, "正在取消当前步骤…", "warning");
      this.controllers.get(id)?.abort("user-cancelled");
    } else {
      task.status = "cancelled";
      task.completedAt = Date.now();
      task.cancelRequested = false;
      this.addEvent(task, "任务已取消。", "warning");
    }
    await this.persist();
    return this.snapshot(task);
  }

  async pump(runTask, canRun = () => true, onClaim = () => {}, onRelease = () => {}) {
    if (this.pumping || !canRun()) return;
    const task = [...this.tasks.values()].filter(item => item.status === "queued").sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!task) return;
    this.pumping = true;
    onClaim();
    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    task.status = "running";
    task.pauseRequested = false;
    task.startedAt ||= Date.now();
    this.addEvent(task, "开始规划任务。", "info");
    await this.persist();
    try {
      const result = await runTask(this.snapshot(task), controller.signal, async (patch, event) => this.update(task.id, patch, event));
      const current = this.tasks.get(task.id);
      if (current) {
        current.status = current.cancelRequested || controller.signal.reason === "user-cancelled" ? "cancelled" : controller.signal.aborted || current.pauseRequested ? "paused" : result?.ok === false ? "failed" : "completed";
        current.completedAt = ["completed", "cancelled"].includes(current.status) ? Date.now() : 0;
        current.pauseRequested = false;
        current.cancelRequested = false;
        this.addEvent(current, current.status === "completed" ? "任务完成。" : current.status === "paused" ? "任务已暂停。" : current.status === "cancelled" ? "任务已取消。" : "任务未能完成。", current.status === "completed" ? "success" : "warning");
      }
    } catch (error) {
      const current = this.tasks.get(task.id);
      if (current) {
        current.status = current.cancelRequested || controller.signal.reason === "user-cancelled" ? "cancelled" : controller.signal.aborted || current.pauseRequested ? "paused" : "failed";
        if (current.status === "cancelled") current.completedAt = Date.now();
        current.pauseRequested = false;
        current.cancelRequested = false;
        this.addEvent(current, current.status === "cancelled" ? "任务已取消。" : current.status === "paused" ? "任务已暂停。" : error.message || "任务执行失败。", current.status === "failed" ? "error" : "warning");
      }
    } finally {
      this.controllers.delete(task.id);
      this.pumping = false;
      onRelease();
      await this.persist();
    }
  }

  persist() {
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.tmp`;
      const tasks = [...this.tasks.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-30);
      await writeFile(temporary, JSON.stringify({ version: 1, tasks }), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, this.filePath);
    });
    return this.writeQueue;
  }
}
