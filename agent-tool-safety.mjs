import { createHash } from "node:crypto";

export const readOnlyAgentTools = new Set([
  "search_web", "search_github", "list_project_files", "read_project_file",
  "list_installed_apps", "list_desktop_windows", "inspect_desktop_window",
  "browser_observe", "capture_desktop_screen", "list_skills", "read_skill"
]);

export function agentToolSignature(name, args) {
  let serialized = "";
  try { serialized = JSON.stringify(args).slice(0, 8000); } catch {}
  return createHash("sha256").update(`${name}:${serialized}`).digest("hex");
}

export function createUncertainToolGuard(initial = []) {
  const pending = new Map(initial.filter(item => item?.signature && item?.name).map(item => [item.signature, item.name]));
  return {
    blocks(name, args) { return pending.has(agentToolSignature(name, args)); },
    observe(name, succeeded) {
      if (succeeded && readOnlyAgentTools.has(name)) pending.clear();
    },
    list() { return [...pending].map(([signature, name]) => ({ signature, name })); }
  };
}
