import assert from "node:assert/strict";
import { createCodexToolBridge } from "../codex-tool-bridge.mjs";
const controller = new AbortController();
const calls = [];
const bridge = await createCodexToolBridge([
  { function: { name: "lookup", description: "Read fixture", parameters: { type: "object", properties: {} } } },
  { function: { name: "capture_desktop_screen", description: "Capture fixture image", parameters: { type: "object", properties: {} } } }
], async (name, args) => {
  calls.push({ name, args });
  return name === "capture_desktop_screen"
    ? { ok: true, data: { width: 2, height: 1 }, image: Buffer.from("fixture image").toString("base64") }
    : { ok: true, data: { value: "fixture" } };
}, controller.signal);
async function request(token, body) {
  return fetch(bridge.url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
try {
  assert.equal((await request("incorrect", { method: "tools/list" })).status, 403);
  const listed = await (await request(bridge.token, { method: "tools/list" })).json();
  assert.deepEqual(listed.tools.map(tool => tool.name), ["lookup", "capture_desktop_screen"]);
  assert.equal((await request(bridge.token, { method: "tools/call", params: { name: "other" } })).status, 400);
  const called = await (await request(bridge.token, { method: "tools/call", params: { name: "lookup", arguments: { key: 1 } } })).json();
  assert.match(called.content[0].text, /fixture/);
  const imageCall = await (await request(bridge.token, { method: "tools/call", params: { name: "capture_desktop_screen" } })).json();
  assert.deepEqual(imageCall.content.map(item => item.type), ["text", "image"]);
  assert.equal(imageCall.content[1].mimeType, "image/jpeg");
  assert.equal(Buffer.from(imageCall.content[1].data, "base64").toString(), "fixture image");
  assert.equal(calls.length, 2);
  controller.abort();
  assert.equal((await request(bridge.token, { method: "tools/call", params: { name: "lookup" } })).status, 409);
  assert.equal(calls.length, 2);
  console.log("Codex bridge: authentication, scope and cancellation checks passed");
} finally { bridge.close(); }
