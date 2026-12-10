import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const inputLimit = 96 * 1024 * 1024;
const outputLimit = 512 * 1024;

export function createVideoPosterLoader(fetchVideo, ffmpeg = process.env.DOT_PET_FFMPEG || "ffmpeg") {
  const cached = new Map();
  const pending = new Map();
  return async function loadPoster(videoPath) {
    if (cached.has(videoPath)) {
      const jpeg = cached.get(videoPath);
      cached.delete(videoPath);
      cached.set(videoPath, jpeg);
      return jpeg;
    }
    if (pending.has(videoPath)) return pending.get(videoPath);
    if (pending.size >= 2) return null;
    const work = (async () => {
      let directory;
      try {
        const input = await fetchVideo(videoPath, {}, AbortSignal.timeout(20000));
        if (!input.body) return null;
        if (Number(input.headers.get("content-length")) > inputLimit) {
          await input.body.cancel();
          return null;
        }
        try {
          directory = await mkdtemp(join(tmpdir(), "dotpet-poster-"));
        } catch (error) {
          await input.body.cancel().catch(() => {});
          throw error;
        }
        // A seekable file also works for MP4s with their index at the end.
        const source = join(directory, "video.mp4");
        let bytes = 0;
        await pipeline(Readable.fromWeb(input.body), new Transform({
          transform(chunk, encoding, callback) {
            bytes += chunk.length;
            if (bytes > inputLimit) callback(new Error("Preview input too large"));
            else callback(null, chunk);
          }
        }), createWriteStream(source, { flags: "wx", mode: 0o600 }));
        const { stdout } = await run(ffmpeg, [
          "-hide_banner", "-loglevel", "error", "-nostdin",
          "-protocol_whitelist", "file,pipe", "-f", "mov", "-enable_drefs", "0",
          "-threads", "1", "-i", source, "-map", "0:v:0", "-frames:v", "1",
          "-filter_threads", "1", "-vf", "scale=360:360:force_original_aspect_ratio=decrease",
          "-an", "-threads", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"
        ], { encoding: "buffer", maxBuffer: outputLimit, timeout: 8000, killSignal: "SIGKILL", windowsHide: true });
        if (stdout.length < 4 || stdout.readUInt16BE(0) !== 0xffd8 || stdout.readUInt16BE(stdout.length - 2) !== 0xffd9) return null;
        cached.set(videoPath, stdout);
        if (cached.size > 24) cached.delete(cached.keys().next().value);
        return stdout;
      } catch {
        return null;
      } finally {
        if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
      }
    })().finally(() => pending.delete(videoPath));
    pending.set(videoPath, work);
    return work;
  };
}
