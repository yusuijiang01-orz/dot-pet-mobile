// Temporary, read-only MCP probe: serves exactly one caller-supplied fixture.
import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
const file = process.env.DOTPET_PILOT_FIXTURE;
if (!file) throw new Error("DOTPET_PILOT_FIXTURE is required");
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
createInterface({ input: process.stdin }).on("line", async line => {
  let req;
  try { req = JSON.parse(line); } catch { return; }
  if (req.id === undefined) return;
  try {
    let result;
    if (req.method === "initialize") result = { protocolVersion: req.params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "dotpet-isolated-probe", version: "1.0.0" } };
    else if (req.method === "tools/list") result = { tools: [{ name: "read_fixture", description: "Read the isolated test fixture FACT.txt.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }] };
    else if (req.method === "tools/call" && req.params?.name === "read_fixture") result = { content: [{ type: "text", text: (await readFile(file, "utf8")).slice(0, 1000) }] };
    else if (req.method === "ping") result = {};
    else throw new Error("Unknown method");
    send({ jsonrpc: "2.0", id: req.id, result });
  } catch (error) { send({ jsonrpc: "2.0", id: req.id, error: { code: -32603, message: error.message } }); }
});
