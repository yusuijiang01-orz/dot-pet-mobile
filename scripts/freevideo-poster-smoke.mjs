import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const ffmpeg = process.env.DOT_PET_FFMPEG || "ffmpeg";
const dir = await mkdtemp(join(tmpdir(), "dotpet-poster-test-"));
const jobId = "j123456789abc", badId = "j123456789abd", busyId = "j123456789abe";
const path = "/freevideo/agent/v1/library/2026-12-10/" + "a".repeat(32) + "/file";
const badPath = path.replace("a".repeat(32), "b".repeat(32));
const time = Date.now();
const history = { sessions: [{ id: "fixture", title: "Old video", createdAt: time, updatedAt: time,
  messages: [jobId, badId, busyId].map(id => ({ id, role: "assistant", text: `[[freevideo:generate:${id}]]`, time })) }] };
let child, upstream, videoReads = 0;
const listen = async server => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
try {
  const video = join(dir, "clip.mp4");
  await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=red:size=180x320:rate=5", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
  const mp4 = await readFile(video);
  upstream = createServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer local-fixture");
    if (req.url === path || req.url === badPath) {
      if (req.url === path) ++videoReads;
      const data = req.url === path ? mp4 : Buffer.from("Not a video");
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": data.length });
      return res.end(data);
    }
    if (req.url.startsWith("/freevideo/agent/v1/jobs/")) {
      const id = req.url.split("/").at(-1);
      return res.end(JSON.stringify({ job: { id, kind: "generate", status: id === busyId ? "running" : "succeeded",
        result: { video: { url: id === badId ? badPath : path } } } }));
    }
    res.end(JSON.stringify({ jobs: [] }));
  });
  const upstreamPort = await listen(upstream), probe = createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const auth = join(dir, "auth.json"), sessions = join(dir, "sessions.json");
  await writeFile(join(dir, "endpoint.json"), JSON.stringify({ url: "http://127.0.0.1:" + upstreamPort }));
  await writeFile(join(dir, "token"), "local-fixture");
  await writeFile(sessions, JSON.stringify(history));
  child = spawn(process.execPath, ["server.mjs"], { cwd: new URL("../", import.meta.url), stdio: "ignore", windowsHide: true,
    env: { ...process.env, DOT_PET_HOST: "127.0.0.1", DOT_PET_PORT: String(port), DOT_PET_AUTH_CONFIG: auth, DOT_PET_HISTORY_CONFIG: sessions,
      DOT_PET_FFMPEG: ffmpeg, DOT_PET_FREEVIDEO_AGENT: dir, DOT_PET_OLLAMA_SEPARATE_MACHINE: "1",
      DOT_PET_INITIAL_USERNAME: "fixture", DOT_PET_INITIAL_PASSWORD: "fixture-password" } });
  const base = "http://127.0.0.1:" + port;
  const request = (path, init) => fetch(base + path, { signal: AbortSignal.timeout(30000), ...init });
  let ready;
  for (let i = 0; i < 80 && !ready; i++) {
    ready = await request("/").then(async r => { await r.body.cancel(); return r.ok; }).catch(() => false);
    if (!ready) await delay(50);
  }
  assert(ready);
  const login = await request("/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "fixture", password: "fixture-password" }) });
  assert.equal(login.status, 200);
  const headers = { Authorization: "Bearer " + (await login.json()).token };
  const job = id => "/api/freevideo/jobs/" + id;
  const poster = job(jobId) + "/poster";
  assert.equal((await request(poster)).status, 401);
  assert.equal((await request(job("j123456789abf") + "/poster", { headers })).status, 404);
  assert.equal((await request(job(busyId) + "/poster", { headers })).status, 404);
  assert.equal(videoReads, 0);
  const covers = await Promise.all([request(poster, { headers }), request(poster, { headers })]);
  for (const response of covers) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "image/jpeg");
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const jpeg = Buffer.from(await response.arrayBuffer());
    assert.equal(jpeg.readUInt16BE(0), 0xffd8);
    assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9);
  }
  assert.equal(videoReads, 1);
  const reused = await request(poster, { headers });
  assert.equal(reused.status, 200);
  await reused.arrayBuffer();
  assert.equal(videoReads, 1);
  assert.equal((await request(job(badId) + "/poster", { headers })).status, 404);
  assert.equal((await request(job(badId) + "/file", { headers })).status, 200);
  const original = await request(job(jobId) + "/file", { headers });
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), mp4);
  console.log("PASS: protected MP4 poster for existing history, deduplication, failure isolation, and byte-identical download");
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit"); child.kill(); await exited;
  }
  if (upstream?.listening) { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); }
  await rm(dir, { recursive: true, force: true });
}
