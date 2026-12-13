// One-time codemod: wires app/page.js and lib/ytdlp.js to components/helper.js.
// Run from the project root:  node scripts/apply-helper-patch.mjs   — then delete this file.
// All-or-nothing: if any anchor isn't found exactly once, nothing is written. Safe to re-run.
import fs from "node:fs";

const PATCHES = {
  "app/page.js": [
    [
      `import { Button } from "@/components/ui/button";`,
      `import { Button } from "@/components/ui/button";\nimport { HelperHeaderButton, api, helperOn } from "@/components/helper";`,
    ],
    // cookies only matter to the hosted server; the helper runs on the visitor's own IP
    [
      `return cookies ? { "x-ytdlp-cookies": toBase64Utf8(cookies) } : {};`,
      `return cookies && !helperOn() ? { "x-ytdlp-cookies": toBase64Utf8(cookies) } : {};`,
    ],
    [
      "const proxyUrl = `/api/proxy?url=${encodeURIComponent(cdnUrl)}`;",
      "const proxyUrl = api(`/api/proxy?url=${encodeURIComponent(cdnUrl)}`);",
    ],
    [
      "fetch(`/api/proxy?url=${encodeURIComponent(url)}`)",
      "fetch(api(`/api/proxy?url=${encodeURIComponent(url)}`))",
    ],
    [
      "`/api/playlist?url=${encodeURIComponent(url.trim())}`,",
      "api(`/api/playlist?url=${encodeURIComponent(url.trim())}`),",
    ],
    [
      "`/api/video?url=${encodeURIComponent(url.trim())}`,",
      "api(`/api/video?url=${encodeURIComponent(url.trim())}`),",
    ],
    [
      "`/api/stream-url?videoId=${videoId}&format=${fmt}&quality=${qual}`,",
      "api(`/api/stream-url?videoId=${videoId}&format=${fmt}&quality=${qual}`),",
    ],
    [
      `<div className="flex items-center gap-1">`,
      `<div className="flex items-center gap-1">\n            <HelperHeaderButton disabled={isBusy} />`,
    ],
  ],
  "lib/ytdlp.js": [
    [
      "Add your own YouTube cookies (the cookie icon, top right) to fix this for most videos.",
      "Add your own YouTube cookies (the cookie icon, top right) or run the on-device helper (the laptop icon) to fix this for most videos.",
    ],
    // Without a JS runtime yt-dlp can't solve YouTube's player challenge and falls back to the android_vr
    // client, whose stream URLs return 403 on download.
    [
      "const opts = { quiet: true, noWarnings: true, ...extra };",
      `// yt-dlp needs a JS runtime for YouTube's player challenge; without one it falls back to android_vr (403s).\n  const opts = { quiet: true, noWarnings: true, jsRuntimes: "node", ...extra };`,
    ],
  ],
};

const count = (s, sub) => s.split(sub).length - 1;
const out = [];
const errors = [];

for (const [file, edits] of Object.entries(PATCHES)) {
  if (!fs.existsSync(file)) {
    errors.push(`${file}: not found (run from the project root)`);
    continue;
  }
  const raw = fs.readFileSync(file, "utf8");
  const crlf = raw.includes("\r\n");
  let src = raw.replace(/\r\n/g, "\n");
  let applied = 0;
  for (const [from, to] of edits) {
    if (src.includes(to)) continue; // already applied
    const n = count(src, from);
    if (n !== 1) {
      errors.push(
        `${file}: expected 1 match, found ${n} for: ${from.slice(0, 70)}`,
      );
      continue;
    }
    src = src.replace(from, () => to);
    applied++;
  }
  out.push([file, crlf ? src.replace(/\n/g, "\r\n") : src, applied]);
}

if (errors.length) {
  console.error("Nothing written:\n  " + errors.join("\n  "));
  process.exit(1);
}
for (const [file, text, applied] of out) {
  fs.writeFileSync(file, text);
  console.log(`${file}: ${applied} edit(s) applied`);
}
