#!/usr/bin/env node
// YT Labs on-device helper. Runs yt-dlp on YOUR computer (so YouTube sees your own IP, not a
// datacenter) and serves the same /api/* routes as the site. No dependencies, Node 18+.
//
//   node ytlabs-helper.mjs --origin https://your-site.vercel.app
//
// Env: YTLABS_PORT (default 47321) · YTLABS_ORIGINS (comma list, same as --origin)
//      YTDLP_PATH (use your own yt-dlp) · YTDLP_EXTRA (extra yt-dlp args, e.g. "--cookies-from-browser firefox")
// shortcut: response shaping below mirrors app/api/*/route.js — if those change, mirror them here.

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

if (typeof fetch !== "function") {
  console.error("Node 18 or newer is required (https://nodejs.org).");
  process.exit(1);
}

const run = promisify(execFile);
const PORT = Number(process.env.YTLABS_PORT) || 47321;
const WIN = process.platform === "win32";
const BIN =
  process.env.YTDLP_PATH ||
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "bin",
    WIN ? "yt-dlp.exe" : "yt-dlp",
  );
const ASSET = WIN
  ? "yt-dlp.exe"
  : process.platform === "darwin"
    ? "yt-dlp_macos"
    : process.arch === "arm64"
      ? "yt-dlp_linux_aarch64"
      : "yt-dlp_linux";
const EXTRA = (process.env.YTDLP_EXTRA || "").split(" ").filter(Boolean); // shortcut: split on spaces, no quoting

// Sites allowed to talk to this helper. Anything else gets a 403, so a random website can't
// make your machine run yt-dlp or fetch through your connection.
const argv = process.argv.slice(2);
const fromFlags = argv.flatMap((a, i) =>
  a === "--origin"
    ? [argv[i + 1]]
    : a.startsWith("--origin=")
      ? [a.slice(9)]
      : [],
);
const ORIGINS = new Set(
  [...fromFlags, process.env.YTLABS_ORIGINS, "http://localhost:3000"]
    .flatMap((s) => (s || "").split(","))
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      try {
        return new URL(s).origin;
      } catch {
        console.error(
          `Bad origin "${s}" — use the full address, e.g. https://your-site.vercel.app`,
        );
        process.exit(1);
      }
    }),
);

// ── yt-dlp ───────────────────────────────────────────────────────────────────
async function ensureBinary() {
  if (fs.existsSync(BIN)) {
    // best-effort self-update: yt-dlp needs fixes every few days to keep up with YouTube
    if (!process.env.YTDLP_PATH)
      run(BIN, ["-U"], { timeout: 120_000 }).catch(() => {});
    return;
  }
  if (process.env.YTDLP_PATH)
    throw new Error(`YTDLP_PATH points to a missing file: ${BIN}`);
  console.log(`Downloading yt-dlp (${ASSET}, ~40 MB) — one time only…`);
  const r = await fetch(
    `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ASSET}`,
  );
  if (!r.ok) throw new Error(`Could not download yt-dlp (HTTP ${r.status}).`);
  fs.mkdirSync(path.dirname(BIN), { recursive: true });
  fs.writeFileSync(BIN, Buffer.from(await r.arrayBuffer()), { mode: 0o755 });
}

function friendly(stderr = "") {
  const raw = stderr.split("\n").find((l) => l.trim()) || "yt-dlp failed";
  if (/sign in to confirm|not a bot|login_required/i.test(raw))
    return 'YouTube is blocking requests from this connection too. Wait a while, switch networks, or restart the helper with YTDLP_EXTRA="--cookies-from-browser firefox".';
  if (/private video/i.test(raw)) return "This video is private.";
  if (/video unavailable|has been removed|does not exist/i.test(raw))
    return "This video is unavailable or has been removed.";
  if (/age[- ]restrict/i.test(raw))
    return 'This video is age-restricted. Restart the helper with YTDLP_EXTRA="--cookies-from-browser firefox" (signed in to YouTube there).';
  if (/members-only|join this channel/i.test(raw))
    return "This video is members-only.";
  return raw.replace(/^ERROR:\s*/i, "").slice(0, 300);
}

async function ytdlp(url, flags) {
  try {
    const { stdout } = await run(
      BIN,
      [
        "--quiet",
        "--no-warnings",
        "--js-runtimes",
        "node",
        ...EXTRA,
        ...flags,
        url,
      ],
      { maxBuffer: 64 * 1024 * 1024, timeout: 60_000, windowsHide: true },
    );
    return stdout;
  } catch (e) {
    throw Object.assign(new Error(friendly(e.stderr || e.message)), {
      stdout: e.stdout,
    });
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────
const bad = (status, message) => Object.assign(new Error(message), { status });

const json = (res, status, body) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
};

const formatDuration = (seconds) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
};

function formatViews(n) {
  if (!n) return null;
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

const dateDisplay = (raw) =>
  raw.length === 8
    ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
    : "";

function videoIdOf(url) {
  try {
    const p = new URL(url);
    if (p.hostname === "youtu.be") return p.pathname.slice(1).split("?")[0];
    if (p.pathname.startsWith("/shorts/"))
      return p.pathname.split("/")[2] || null;
    return p.searchParams.get("v") || null;
  } catch {
    return null;
  }
}

// ── /api/video ───────────────────────────────────────────────────────────────
async function video(q) {
  const id = videoIdOf(q.get("url"));
  if (!id) throw bad(400, "Invalid video URL — must contain a video ID");
  const info = JSON.parse(
    await ytdlp(`https://www.youtube.com/watch?v=${id}`, [
      "--dump-single-json",
    ]),
  );
  const raw = info.upload_date || "";
  const thumbs = info.thumbnails || [];
  return {
    videoId: id,
    title: info.title || "Unknown",
    author: info.uploader || info.channel || "Unknown",
    channelId: info.channel_id || null,
    width: info.width || null,
    height: info.height || null,
    duration: formatDuration(info.duration || 0),
    durationSeconds: info.duration || 0,
    thumbnail:
      thumbs.find((t) => t.id === "maxresdefault")?.url ||
      thumbs.find((t) => (t.width || 0) >= 1280)?.url ||
      info.thumbnail ||
      `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    viewCount: info.view_count || 0,
    viewCountDisplay: formatViews(info.view_count),
    likeCount: info.like_count || 0,
    uploadDate: raw,
    uploadDateDisplay: dateDisplay(raw),
    description: (info.description || "").slice(0, 300),
    categories: info.categories || [],
    tags: (info.tags || []).slice(0, 8),
  };
}

// ── /api/playlist ────────────────────────────────────────────────────────────
const UNAVAILABLE_TITLES = new Set([
  "[private video]",
  "[deleted video]",
  "[unavailable]",
]);

function isAvailable(e) {
  if (!e || !e.id) return false;
  if (UNAVAILABLE_TITLES.has((e.title || "").toLowerCase().trim()))
    return false;
  return e.availability !== "private" && e.availability !== "needs_auth";
}

async function playlist(q) {
  let playlistId;
  try {
    playlistId = new URL(q.get("url")).searchParams.get("list");
  } catch {}
  if (!playlistId)
    throw bad(400, "Invalid playlist URL — must contain ?list=...");

  let out;
  try {
    out = await ytdlp(`https://www.youtube.com/playlist?list=${playlistId}`, [
      "--dump-single-json",
      "--flat-playlist",
      "--ignore-errors",
    ]);
  } catch (e) {
    // --ignore-errors exits non-zero when some entries are unavailable but still prints the playlist
    if (!e.stdout?.startsWith("{")) throw e;
    out = e.stdout;
  }
  const data = JSON.parse(out);
  const all = data.entries || [];
  const entries = all.filter(isAvailable);
  let idx = 1;
  const videos = entries.map((e) => {
    const secs = e.duration || 0;
    const raw = e.upload_date || "";
    return {
      videoId: e.id,
      title: e.title || "Unknown",
      duration: formatDuration(secs),
      durationSeconds: secs,
      thumbnail: `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`,
      author:
        e.uploader || e.channel || e.uploader_id || data.uploader || "Unknown",
      index: idx++,
      viewCount: e.view_count || 0,
      uploadDate: raw,
      uploadDateDisplay: dateDisplay(raw),
    };
  });
  const totalSeconds = videos.reduce((sum, v) => sum + v.durationSeconds, 0);
  const avgSeconds =
    videos.length > 0 ? Math.round(totalSeconds / videos.length) : 0;
  return {
    playlistId,
    title: data.title || "Unknown Playlist",
    author: data.uploader || data.channel || "Unknown",
    videoCount: videos.length,
    unavailableCount: all.length - entries.length,
    videos,
    totalDuration: formatDuration(totalSeconds),
    totalSeconds,
    averageDuration: formatDuration(avgSeconds),
    averageSeconds: avgSeconds,
  };
}

// ── /api/stream-url ──────────────────────────────────────────────────────────
// Every stream URL we hand out is remembered here, so /api/proxy can have yt-dlp itself download it.
const STREAMS = new Map();

// Each tier ends in an unconstrained fallback: a portrait Short's `height` is its LARGER side,
// so a hard cap could otherwise exclude every format.
const tier = (h) =>
  `bestvideo[height<=${h}][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/bestvideo+bestaudio/best`;
const FORMATS = {
  highest: tier(1080), // ffmpeg.wasm buffers whole streams in RAM, so the site caps at 1080p
  "1080p": tier(1080),
  "720p": tier(720),
  "480p": tier(480),
  "360p": tier(360),
  lowest: "worstvideo+worstaudio/worst/bestvideo+bestaudio/best",
};

async function streamUrl(q) {
  const videoId = q.get("videoId");
  if (!videoId) throw bad(400, "Missing videoId");
  const format = q.get("format") || "mp4";
  const quality = q.get("quality") || "highest";
  const f =
    format === "mp3"
      ? "bestaudio[ext=m4a]/bestaudio/best"
      : Object.hasOwn(FORMATS, quality)
        ? FORMATS[quality]
        : FORMATS.highest;

  // One call: the JSON already carries the signed CDN URL(s) of the selected format(s).
  const info = JSON.parse(
    await ytdlp(`https://www.youtube.com/watch?v=${videoId}`, [
      "--dump-single-json",
      "-f",
      f,
    ]),
  );
  const rf = info.requested_formats;
  const urls = (rf?.length ? rf.map((x) => x.url) : [info.url]).filter(Boolean);
  if (urls.length === 0) throw bad(500, "No stream URLs found");
  for (const x of rf?.length ? rf : [info]) {
    if (!x.url || !x.format_id) continue;
    STREAMS.set(x.url, { videoId, formatId: x.format_id });
    if (STREAMS.size > 100) STREAMS.delete(STREAMS.keys().next().value);
  }

  let videoExt = "mp4";
  let audioExt = "m4a";
  if (rf?.length >= 2) {
    videoExt = rf[0]?.ext || "mp4";
    audioExt = rf[1]?.ext || "m4a";
  } else if (rf?.length === 1) {
    videoExt = rf[0]?.ext || "mp4";
    audioExt = rf[0]?.ext || "mp4";
  } else if (info.ext) {
    videoExt = info.ext;
    audioExt = info.ext;
  }

  return {
    videoId,
    title: info.title || "Unknown",
    filename: (info.title || `media_${videoId}`)
      .replace(/[^\w\s\-]/g, "")
      .trim()
      .replace(/\s+/g, "_")
      .slice(0, 100),
    format,
    quality,
    streamType: urls.length === 1 ? "single" : "dual",
    url: urls[0],
    videoUrl: urls.length > 1 ? urls[0] : null,
    audioUrl: urls.length > 1 ? urls[1] : null,
    videoExt,
    audioExt: format === "mp3" ? info.ext || audioExt : audioExt,
    durationSeconds: info.duration || 0,
  };
}

// ── /api/proxy ───────────────────────────────────────────────────────────────
// googlevideo.com sends no CORS headers, so the page can't read it directly; we relay the bytes.
// Streams we issued via /api/stream-url are downloaded by yt-dlp itself; anything else (thumbnails) is
// fetched directly in 4 MB ranges.
// shortcut: no Range passthrough from the browser (the site never seeks), no gzip.
const CDN_SUFFIXES = [".googlevideo.com", ".youtube.com", ".ytimg.com"];
const CHUNK = 4 * 1024 * 1024; // YouTube's CDN resets long single-range reads; 4 MB ranges are reliable
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

async function fetchRange(target, pos) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(target, {
        headers: {
          "User-Agent": UA,
          "Accept-Encoding": "identity",
          Range: `bytes=${pos}-${pos + CHUNK - 1}`,
        },
      });
      if (r.status < 500 || attempt >= 3) return r;
    } catch (e) {
      if (attempt >= 3) throw e;
    }
    await new Promise((ok) => setTimeout(ok, 500 * attempt));
  }
}

const drained = (res) =>
  new Promise((ok) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      ok();
    };
    res.on("drain", done);
    res.on("close", done);
  });

// yt-dlp sends exactly what YouTube expects for each player client; our own CDN requests did not (they got
// 403s partway through the file). It re-extracts first, so the bytes start a few seconds after the click.
// shortcut: no Content-Length, so the page's progress bar is approximate.
async function viaYtdlp(target, { videoId, formatId }, res) {
  const child = spawn(
    BIN,
    [
      "--quiet",
      "--no-warnings",
      "--js-runtimes",
      "node",
      ...EXTRA,
      "--no-playlist",
      "-f",
      formatId,
      "-o",
      "-",
      `https://www.youtube.com/watch?v=${videoId}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let stderr = "";
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
  const exited = new Promise((ok) => {
    child.on("close", ok);
    child.on("error", (e) => ((stderr = e.message), ok(-1)));
  });
  let closed = false;
  res.on("close", () => {
    closed = true;
    child.kill();
  });
  for await (const buf of child.stdout) {
    if (!res.headersSent)
      res.writeHead(200, {
        "Content-Type":
          new URL(target).searchParams.get("mime") ||
          "application/octet-stream",
        "Cache-Control": "no-store",
      });
    if (!res.write(buf)) await drained(res);
  }
  if ((await exited) !== 0 && !closed) throw bad(502, friendly(stderr));
  if (!closed) res.end();
}

async function proxy(q, res) {
  const target = q.get("url");
  let host;
  try {
    const u = new URL(target);
    if (u.protocol !== "https:") throw 0;
    host = u.hostname;
  } catch {
    throw bad(400, "Missing or invalid url");
  }
  if (!CDN_SUFFIXES.some((s) => host.endsWith(s)))
    throw bad(403, "URL not allowed — only YouTube CDN URLs are proxied");

  const stream = STREAMS.get(target);
  if (stream) return viaYtdlp(target, stream, res);

  let closed = false;
  res.on("close", () => (closed = true));
  let pos = 0;
  let total = Infinity;
  while (pos < total && !closed) {
    const r = await fetchRange(target, pos);
    if (r.status === 416) break; // past EOF
    if (!r.ok) throw bad(r.status, `CDN error ${r.status}`);
    if (r.status === 200 && pos > 0)
      throw bad(502, "CDN ignored the Range header");
    if (!res.headersSent) {
      const m = /\/(\d+)$/.exec(r.headers.get("content-range") || "");
      if (m) total = Number(m[1]);
      const len = m ? m[1] : r.headers.get("content-length");
      res.writeHead(200, {
        "Content-Type":
          r.headers.get("content-type") || "application/octet-stream",
        "Cache-Control": "no-store",
        ...(len && { "Content-Length": len }),
      });
    }
    let n = 0;
    for await (const buf of r.body) {
      if (closed) return;
      n += buf.length;
      if (!res.write(buf)) await drained(res);
    }
    pos += n;
    if (r.status === 200 || n === 0) break; // CDN ignored Range (sent the whole file) or nothing left
  }
  res.end();
}

// ── server ───────────────────────────────────────────────────────────────────
const ROUTES = {
  "/api/video": video,
  "/api/playlist": playlist,
  "/api/stream-url": streamUrl,
  "/api/proxy": proxy,
};

const server = http.createServer(async (req, res) => {
  try {
    const { pathname, searchParams: q } = new URL(req.url, "http://localhost");
    // Host check blocks DNS rebinding; the origin check below blocks every site except yours.
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host))
      throw bad(403, "Bad Host header");
    const origin = req.headers.origin;
    const originOk = ORIGINS.has(origin);
    if (originOk) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    if (req.method !== "GET") throw bad(405, "GET only");
    if (pathname === "/ping") return json(res, 200, { helper: "ytlabs" }); // readable cross-origin only by allowed sites
    if (!Object.hasOwn(ROUTES, pathname)) throw bad(404, "Not found");
    if (!originOk)
      throw bad(
        403,
        "Origin not allowed. Start the helper with --origin <your site's address>.",
      );
    const out = await ROUTES[pathname](q, res);
    if (out !== undefined) json(res, 200, out);
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(e.message);
    if (res.headersSent) res.destroy();
    else json(res, e.status || 500, { error: e.message });
  }
});

server.on("error", (e) => {
  console.error(
    e.code === "EADDRINUSE"
      ? `Port ${PORT} is busy — is the helper already running?`
      : e.message,
  );
  process.exit(1);
});

try {
  await ensureBinary();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
server.listen(PORT, "127.0.0.1", () =>
  console.log(
    `YT Labs helper is running on http://127.0.0.1:${PORT}\nAllowed sites: ${[...ORIGINS].join(", ")}\nLeave this window open, then click Connect on the site. Ctrl+C to stop.`,
  ),
);
