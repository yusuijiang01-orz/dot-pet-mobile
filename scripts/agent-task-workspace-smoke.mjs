import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentTaskStore } from "../agent-task-store.mjs";
import { executeAgentTool, findExplicitProjectWorkspace, resolveExplicitProjectWorkspace } from "../agent-tools.mjs";
import { deriveInteractionAuthorization } from "../interaction-authorization.mjs";

const root = await mkdtemp(join(tmpdir(), "dotpet-workspace-smoke-"));
try {
  const project = join(root, "target project");
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "target-only.md"), "target project marker", "utf8");
  const userText = `请在后台检查这个项目：\`${project}\`，完成后总结。`;
  const selected = await findExplicitProjectWorkspace(userText);
  assert.equal(selected, project);
  await assert.rejects(() => resolveExplicitProjectWorkspace(project, "请检查项目"), /用户原始请求/);
  await assert.rejects(() => findExplicitProjectWorkspace("请检查 C:\\ 盘根目录"), /整个磁盘根目录/);
  await assert.rejects(() => findExplicitProjectWorkspace("帮我检查 D:\\not-created-dotpet-workspace"), /不存在/);
  assert.equal(await findExplicitProjectWorkspace("请帮我改进 Dot-pet"), null);
  const listing = await executeAgentTool("list_project_files", {}, { workspace: { root: selected }, userText });
  assert.equal(listing.ok, true);
  assert.equal(listing.data.root, project);
  assert(listing.data.files.includes("target-only.md"));

  const storeFile = join(root, "state", "tasks.json");
  const store = new AgentTaskStore(storeFile);
  await store.init();
  const authorization = deriveInteractionAuthorization("请在后台打开豆包并询问它如何改进这个项目。");
  const task = await store.create("检查目标项目", "chat", { workspaceRoot: selected, actionAuthorization: authorization });
  assert.equal(task.workspaceRoot, project);
  assert.deepEqual(task.actionAuthorization, authorization);
  const persisted = JSON.parse(await readFile(storeFile, "utf8"));
  assert.equal(persisted.tasks[0].workspaceRoot, project);
  assert.deepEqual(persisted.tasks[0].actionAuthorization, authorization);

  const restored = new AgentTaskStore(storeFile);
  await restored.init();
  assert.equal(restored.get(task.id).workspaceRoot, project);
  assert.deepEqual(restored.get(task.id).actionAuthorization, authorization);
  console.log(JSON.stringify({ ok: true, selected, persistedAndRestored: true, actionScopePersisted: true, modelInventedPathRejected: true }));
} finally {
  await rm(root, { recursive: true, force: true });
}
