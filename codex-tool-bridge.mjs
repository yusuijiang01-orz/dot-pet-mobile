import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

export async function createCodexToolBridge(tools, execute, signal) {
  const token = randomBytes(32).toString("hex");
  const allowed = new Map(tools.map(tool => [tool.function.name, tool.function]));
  const server = createServer(async (req, res) => {
    const send = (status, body) => { if (!res.destroyed) { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); } };
    const supplied = Buffer.from(String(req.headers.authorization || ""));
    const expected = Buffer.from(`Bearer ${token}`);
    if (req.method !== "POST" || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return send(403, { error: "Forbidden" });
    try {
      let raw = "";
      for await (const chunk of req) { raw += chunk; if (raw.length > 100_000) throw new Error("请求过大"); }
      const data = JSON.parse(raw);
      if (data.method === "tools/list") return send(200, { tools: [...allowed.values()].map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.parameters })) });
      const name = data.params?.name;
      if (data.method !== "tools/call" || !allowed.has(name)) return send(400, { error: "工具不在本轮允许范围内" });
      if (signal?.aborted) return send(409, { error: "任务已停止" });
      const result = await execute(name, data.params?.arguments || {});
      return send(200, { content: [{ type: "text", text: JSON.stringify(result.ok ? result.data : { error: result.error }) }], isError: !result.ok });
    } catch (error) { send(500, { error: String(error.message || error).slice(0, 500) }); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { url: `http://127.0.0.1:${server.address().port}/`, token, close: () => { server.closeAllConnections(); server.close(); } };
}
