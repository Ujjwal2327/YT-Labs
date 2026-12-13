// Self-check for public/ytlabs-helper.mjs: origin/Host gates and API response shapes, using a
// stub yt-dlp (no network). Run from the project root:  node scripts/test-ytlabs-helper.mjs
// shortcut: stub is a node shebang script, so this runs on macOS/Linux only; the direct-CDN path
// (thumbnails) is not covered here (needs a fake googlevideo host) — upgrade if that logic changes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PORT = 47990;
const ORIGIN = "https://site.test";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytlabs-test-"));
const stub = path.join(dir, "yt-dlp");
fs.writeFileSync(
  stub,
  `#!/usr/bin/env node
const a = process.argv.slice(2);
const fs = require("fs");
if (a.includes("-o")) { // download mode: yt-dlp -f <id> -o - <url>
  const id = a[a.indexOf("-f") + 1], url = a[a.length - 1];
  if (a[a.indexOf("-o") + 1] !== "-") process.exit(3);
  if (url.endsWith("fail")) { console.error("ERROR: [youtube] fail: Private video. Sign in if you have been granted access"); process.exit(1); }
  if (url.endsWith("slow")) { fs.writeFileSync(process.env.PIDFILE, String(process.pid)); setInterval(() => process.stdout.write(Buffer.alloc(65536, id)), 20); }
  else { process.stdout.write(Buffer.alloc(3 * 1024 * 1024, id), () => process.exit(0)); }
} else {
const info = { title: "Test: Video!", uploader: "Tester", duration: 205, view_count: 1500000, upload_date: "20240131",
  thumbnails: [{ id: "maxresdefault", url: "https://i.ytimg.com/vi/abc/maxresdefault.jpg" }], tags: ["a"], width: 1920, height: 1080 };
if (a.includes("--flat-playlist")) {
  console.log(JSON.stringify({ title: "PL", uploader: "Tester", entries: [
    { id: "v1", title: "One", duration: 60 }, { id: "v2", title: "[Private video]" } ] }));
  process.exit(1); // like --ignore-errors with an unavailable entry
}
const f = a[a.indexOf("-f") + 1] || "";
if (a.includes("-f") && f.startsWith("bestaudio")) info.url = "https://x.googlevideo.com/audio", info.ext = "m4a", info.format_id = "140";
else if (a.includes("-f")) info.requested_formats = [{ url: "https://x.googlevideo.com/v", ext: "mp4", format_id: "137" }, { url: "https://x.googlevideo.com/a", ext: "m4a", format_id: "140" }];
console.log(JSON.stringify(info));
}
`,
  { mode: 0o755 },
);

const child = spawn(
  process.execPath,
  ["public/ytlabs-helper.mjs", "--origin", ORIGIN],
  {
    env: {
      ...process.env,
      YTLABS_PORT: String(PORT),
      YTDLP_PATH: stub,
      PIDFILE: path.join(dir, "pid"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
await new Promise((ok, fail) => {
  child.stdout.on("data", (d) => String(d).includes("running") && ok());
  child.on("exit", () => fail(new Error("helper exited early")));
});

// abortAfter: destroy the request once this many body bytes arrived (simulates the browser tab closing)
const get = (
  p,
  { origin, host = `127.0.0.1:${PORT}`, method = "GET", abortAfter } = {},
) =>
  new Promise((ok, fail) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        path: p,
        method,
        headers: { Host: host, ...(origin && { Origin: origin }) },
      },
      (res) => {
        const chunks = [];
        let n = 0;
        res.on("data", (c) => {
          chunks.push(c);
          n += c.length;
          if (abortAfter && n >= abortAfter)
            (req.destroy(), ok({ aborted: true }));
        });
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          const isJson = String(res.headers["content-type"]).includes("json");
          ok({
            status: res.statusCode,
            headers: res.headers,
            body,
            json: isJson ? JSON.parse(body) : String(body),
          });
        });
      },
    );
    req.on("error", (e) => (e.code === "ECONNRESET" ? null : fail(e)));
    req.end();
  });
const enc = encodeURIComponent;

try {
  // gates
  let r = await get("/ping");
  assert.equal(r.status, 200);
  assert.equal(
    r.headers["access-control-allow-origin"],
    undefined,
    "ping must not be CORS-readable by strangers",
  );
  r = await get("/ping", { origin: ORIGIN });
  assert.equal(r.headers["access-control-allow-origin"], ORIGIN);
  assert.equal(
    (await get("/ping", { host: "evil.test" })).status,
    403,
    "bad Host (DNS rebinding)",
  );
  assert.equal(
    (await get(`/api/video?url=${enc("https://youtu.be/abc")}`)).status,
    403,
    "no Origin",
  );
  assert.equal(
    (
      await get(`/api/video?url=${enc("https://youtu.be/abc")}`, {
        origin: "https://evil.test",
      })
    ).status,
    403,
    "wrong Origin",
  );
  assert.equal(
    (await get("/api/video", { origin: ORIGIN, method: "POST" })).status,
    405,
  );

  // shapes
  r = await get(
    `/api/video?url=${enc("https://www.youtube.com/watch?v=abc")}`,
    { origin: ORIGIN },
  );
  assert.equal(r.status, 200);
  assert.deepEqual(
    [
      r.json.videoId,
      r.json.duration,
      r.json.viewCountDisplay,
      r.json.uploadDateDisplay,
    ],
    ["abc", "3:25", "1.5M", "2024-01-31"],
  );
  assert.equal(
    (
      await get(`/api/video?url=${enc("https://example.com/")}`, {
        origin: ORIGIN,
      })
    ).status,
    400,
  );

  r = await get(
    `/api/playlist?url=${enc("https://www.youtube.com/playlist?list=PL1")}`,
    { origin: ORIGIN },
  );
  assert.deepEqual(
    [r.status, r.json.videoCount, r.json.unavailableCount],
    [200, 1, 1],
  );

  r = await get("/api/stream-url?videoId=abc&format=mp4&quality=720p", {
    origin: ORIGIN,
  });
  assert.deepEqual(
    [
      r.json.streamType,
      r.json.videoUrl,
      r.json.audioUrl,
      r.json.videoExt,
      r.json.audioExt,
      r.json.filename,
    ],
    [
      "dual",
      "https://x.googlevideo.com/v",
      "https://x.googlevideo.com/a",
      "mp4",
      "m4a",
      "Test_Video",
    ],
  );
  r = await get("/api/stream-url?videoId=abc&format=mp3&quality=highest", {
    origin: ORIGIN,
  });
  assert.deepEqual(
    [r.json.streamType, r.json.url, r.json.audioExt],
    ["single", "https://x.googlevideo.com/audio", "m4a"],
  );
  assert.equal((await get("/api/stream-url", { origin: ORIGIN })).status, 400);

  // downloads of URLs we issued are done by yt-dlp itself (-f <format id> -o -)
  const proxyOf = (u, o) =>
    get(`/api/proxy?url=${enc(u)}`, { origin: ORIGIN, ...o });
  await get("/api/stream-url?videoId=abc&format=mp4", { origin: ORIGIN });
  r = await proxyOf("https://x.googlevideo.com/v");
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 3 * 1024 * 1024);
  assert.equal(
    String(r.body.subarray(0, 6)),
    "137137",
    "should download format 137 (the video stream)",
  );
  r = await proxyOf("https://x.googlevideo.com/a");
  assert.equal(String(r.body.subarray(0, 3)), "140");

  await get("/api/stream-url?videoId=fail&format=mp4", { origin: ORIGIN });
  r = await proxyOf("https://x.googlevideo.com/v");
  assert.deepEqual([r.status, r.json.error], [502, "This video is private."]);

  await get("/api/stream-url?videoId=slow&format=mp4", { origin: ORIGIN });
  assert.equal(
    (await proxyOf("https://x.googlevideo.com/v", { abortAfter: 200_000 }))
      .aborted,
    true,
  );
  await new Promise((ok) => setTimeout(ok, 500));
  const pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8"));
  assert.throws(
    () => process.kill(pid, 0),
    { code: "ESRCH" },
    "yt-dlp must be killed when the browser disconnects",
  );

  // proxy allowlist (SSRF guard)
  for (const bad of [
    "http://127.0.0.1:1/x",
    "https://example.com/x",
    "https://evilgooglevideo.com/x",
    "http://a.googlevideo.com/x",
  ])
    assert.ok(
      [400, 403].includes(
        (await get(`/api/proxy?url=${enc(bad)}`, { origin: ORIGIN })).status,
      ),
      bad,
    );

  console.log("all checks passed");
} finally {
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
