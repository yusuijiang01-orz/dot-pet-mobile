import assert from "node:assert/strict";
import { executeAgentTool } from "../agent-tools.mjs";

assert.equal(process.platform, "win32", "installed app tool smoke requires Windows");
const listed = await executeAgentTool("list_installed_apps", {}, { userText: "请帮我打开 Photoshop" });
assert.equal(listed.ok, true, listed.error);
assert(listed.data.apps.some(app => app.name === "Adobe Photoshop 2024"), "Windows app catalog should expose a real installed Photoshop entry");
assert(listed.data.apps.every(app => Object.keys(app).every(key => key === "name")), "the model should see app names only, not executable paths or app IDs");

const ambiguous = await executeAgentTool("open_installed_app", { app: "Photoshop" }, { userText: "请帮我打开 Photoshop" });
assert.equal(ambiguous.ok, false, "ambiguous versions must not launch");
assert.match(ambiguous.error, /匹配到多个应用/);

const unrelated = await executeAgentTool("open_installed_app", { app: "Photoshop" }, { userText: "请帮我打开 Excel" });
assert.equal(unrelated.ok, false, "the requested app must be named in this user message");
assert.match(unrelated.error, /明确提到/);

console.log(JSON.stringify({ ok: true, installedApps: listed.data.apps.length, photoshopChoices: listed.data.apps.filter(app => app.name.includes("Photoshop")).map(app => app.name), launchAttempts: 0 }, null, 2));
