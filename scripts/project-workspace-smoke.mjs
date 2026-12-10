import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { executeAgentTool } from "../agent-tools.mjs";

assert.equal(process.platform, "win32", "project workspace smoke requires Windows");
const tempRoot = await mkdtemp(join(tmpdir(), "dotpet-project-workspace-"));

try {
  const sourceDir = join(tempRoot, "src");
  const credentialDir = join(tempRoot, "credentials");
  await mkdir(sourceDir);
  await mkdir(credentialDir);
  await writeFile(join(tempRoot, "README.md"), "# Temporary Workspace\n", "utf8");
  await writeFile(join(sourceDir, "app.mjs"), "export const value = 'workspace';\n", "utf8");
  await writeFile(join(sourceDir, "worker.py"), "value = 'python workspace'\n", "utf8");
  await writeFile(join(tempRoot, ".env"), "TOKEN=do-not-list\n", "utf8");
  await writeFile(join(credentialDir, "notes.md"), "private credentials\n", "utf8");

  const workspace = { root: process.cwd() };
  const selected = await executeAgentTool("select_project_workspace", { path: tempRoot }, {
    userText: `请检查这个项目目录 ${tempRoot}`,
    workspace
  });
  assert.equal(selected.ok, true, selected.error);
  assert.equal(workspace.root, tempRoot, "selection must update only the current request workspace");

  const listed = await executeAgentTool("list_project_files", {}, { userText: "检查项目文件", workspace });
  assert.equal(listed.ok, true, listed.error);
  assert.equal(listed.data.root, tempRoot);
  assert(listed.data.files.includes("README.md"));
  assert(listed.data.files.includes(join("src", "app.mjs")));
  assert(listed.data.files.includes(join("src", "worker.py")), "common Python source files should be discoverable");
  assert(!listed.data.files.some(file => file.toLowerCase().includes("credentials")), "credential directories must be excluded");
  assert(!listed.data.files.some(file => file.toLowerCase().includes(".env")), "environment files must be excluded");

  const read = await executeAgentTool("read_project_file", { path: "src/app.mjs" }, { userText: "读取项目文件", workspace });
  assert.equal(read.ok, true, read.error);
  assert.match(read.data.content, /workspace/);

  const readPython = await executeAgentTool("read_project_file", { path: "src/worker.py" }, { userText: "读取项目文件", workspace });
  assert.equal(readPython.ok, true, readPython.error);
  assert.match(readPython.data.content, /python workspace/);

  const patched = await executeAgentTool("apply_project_patch", { path: "src/worker.py", oldText: "python workspace", newText: "patched workspace" }, { userText: "请修改项目文件", workspace });
  assert.equal(patched.ok, true, patched.error);
  assert.equal(patched.data.verified, true);
  assert.match(await readFile(join(tempRoot, "src", "worker.py"), "utf8"), /patched workspace/);
  assert.match(await readFile(resolve(tempRoot, patched.data.backup), "utf8"), /python workspace/);

  const readCredential = await executeAgentTool("read_project_file", { path: "credentials/notes.md" }, { userText: "读取项目文件", workspace });
  assert.equal(readCredential.ok, false, "credential directories must not be readable");

  const traversal = await executeAgentTool("read_project_file", { path: "../outside.md" }, { userText: "读取项目文件", workspace });
  assert.equal(traversal.ok, false, "workspace-relative traversal must be rejected");

  const unauthorized = await executeAgentTool("select_project_workspace", { path: tempRoot }, {
    userText: "请检查项目目录",
    workspace
  });
  assert.equal(unauthorized.ok, false, "workspace path must appear in the current user message");

  const driveRoot = await executeAgentTool("select_project_workspace", { path: "C:" }, {
    userText: `请检查 C:${String.fromCharCode(92)}`,
    workspace
  });
  assert.equal(driveRoot.ok, false, "a whole drive must not become the project workspace");

  const protectedPath = join(process.env.WINDIR || "C:\\Windows", "System32");
  const protectedSelection = await executeAgentTool("select_project_workspace", { path: protectedPath }, {
    userText: `请检查 ${protectedPath}`,
    workspace
  });
  assert.equal(protectedSelection.ok, false, "Windows system directories must not be selected as project workspaces");

  console.log(JSON.stringify({ ok: true, selected: "temporary user-mentioned project", listedFiles: listed.data.files, readWithinRoot: true, pythonSourceSupported: true, patchAndBackupVerified: true, secretsExcluded: true, traversalBlocked: true, unmentionedPathBlocked: true, driveRootBlocked: true, systemDirectoryBlocked: true }, null, 2));
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
