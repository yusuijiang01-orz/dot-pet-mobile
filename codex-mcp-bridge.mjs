// Private stdio-to-loopback bridge; authority stays with the Dot-pet server.
import { createInterface } from "node:readline";
const endpoint = process.env.DOTPET_BRIDGE_URL;
const token = process.env.DOTPET_BRIDGE_TOKEN;
if (!endpoint || !token) throw new Error("Missing per-turn bridge credentials");
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
createInterface({ input: process.stdin }).on("line", async line => {
  let req; try { req = JSON.parse(line); } catch { return; }
  if (req.id === undefined) return;
  try {
    let result;
    if (req.method === "initialize") result = { protocolVersion: req.params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "dot-pet", version: "1.0.0" } };
    else if (req.method === "ping") result = {};
    else if (req.method === "tools/list" || req.method === "tools/call") {
      const response = await fetch(endpoint, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ method: req.method, params: req.params || {} }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Dot-pet 工具请求失败");
      result = data;
    } else throw new Error("Unknown method");
    send({ jsonrpc: "2.0", id: req.id, result });
  } catch (error) { send({ jsonrpc: "2.0", id: req.id, error: { code: -32603, message: String(error.message || error) } }); }
});
