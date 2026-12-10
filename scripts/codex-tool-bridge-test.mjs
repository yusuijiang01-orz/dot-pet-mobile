import assert from "node:assert/strict";
import { createCodexToolBridge } from "../codex-tool-bridge.mjs";
const controller = new AbortController();
const calls = [];
const bridge = await createCodexToolBridge([{ function: { name: "lookup", description: "Read fixture", parameters: { type: "object", properties: {} } } }], async (name, args) => { calls.push({ name, args }); return { ok: true, data: { value: "fixture" } }; }, controller.signal);
async function request(token, body) {
  return fetch(bridge.url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
try {
  assert.equal((await request("incorrect", { method: "tools/list" })).status, 403);
  const listed = await (await request(bridge.token, { method: "tools/list" })).json();
  assert.deepEqual(listed.tools.map(tool => tool.name), ["lookup"]);
  assert.equal((await request(bridge.token, { method: "tools/call", params: { name: "other" } })).status, 400);
  const called = await (await request(bridge.token, { method: "tools/call", params: { name: "lookup", arguments: { key: 1 } } })).json();
  assert.match(called.content[0].text, /fixture/);
  assert.equal(calls.length, 1);
  controller.abort();
  assert.equal((await request(bridge.token, { method: "tools/call", params: { name: "lookup" } })).status, 409);
  assert.equal(calls.length, 1);
  console.log("Codex bridge: authentication, scope and cancellation checks passed");
} finally { bridge.close(); }
