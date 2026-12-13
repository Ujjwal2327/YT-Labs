// 📁 components/helper.js
"use client";

// On-device helper integration. When the visitor runs public/ytlabs-helper.mjs on their own
// computer, every /api/* call goes to it (127.0.0.1) instead of this site's server, so YouTube
// sees the visitor's own IP instead of a datacenter one. Without it, nothing changes.
//
// The browser may ask the visitor to allow this site to reach apps on their device. That prompt is
// why we only ping the helper after the visitor opted in once (the stored flag) — never on first load.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Info,
  Laptop,
  Loader2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const HELPER_URL = "http://127.0.0.1:47321";
const PREF_KEY = "ytlabs_helper";

// Module-level so plain (non-React) functions like fetchViaCorsProxy can use api() too.
let active = false;
export const helperOn = () => active;
export const api = (path) => (active ? HELPER_URL : "") + path;

async function ping() {
  try {
    const r = await fetch(`${HELPER_URL}/ping`, {
      signal: AbortSignal.timeout(2000),
    });
    return (await r.json()).helper === "ytlabs";
  } catch {
    return false;
  }
}

export function HelperHeaderButton({ disabled }) {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(false);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  const setActive = (v) => {
    active = v;
    setOn(v);
  };

  const connect = async () => {
    setChecking(true);
    setFailed(false);
    const ok = await ping();
    setActive(ok);
    setFailed(!ok);
    setChecking(false);
    try {
      if (ok) localStorage.setItem(PREF_KEY, "1");
    } catch {}
  };

  const disconnect = () => {
    setActive(false);
    try {
      localStorage.removeItem(PREF_KEY);
    } catch {}
  };

  useEffect(() => {
    try {
      if (localStorage.getItem(PREF_KEY)) connect();
    } catch {}
  }, []);

  const cmd = open
    ? `node ytlabs-helper.mjs --origin ${window.location.origin}`
    : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  const steps = [
    <>
      <a
        href="/ytlabs-helper.mjs"
        download
        className="text-primary hover:underline"
      >
        Download ytlabs-helper.mjs
      </a>{" "}
      — one file, no dependencies, open source: read it before you run it.
    </>,
    <>
      Install{" "}
      <a
        href="https://nodejs.org"
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary hover:underline"
      >
        Node.js 18+
      </a>{" "}
      if you don't have it, then run this in a terminal opened in the folder
      with the file (the first run downloads yt-dlp, about 40 MB):
    </>,
    <>
      Leave that window open and click <strong>Connect</strong>. If your browser
      asks to let this site reach apps on your device, choose Allow.
    </>,
  ];

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setOpen(true)}
            disabled={disabled}
            className="relative"
          >
            <Laptop className="w-4 h-4" />
            {on && (
              <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-green-500" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {on ? "On-device helper (connected)" : "Download on your own device"}
        </TooltipContent>
      </Tooltip>

      {/* Portal: the header's backdrop-blur would otherwise trap this fixed overlay inside the header. */}
      {open &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-background/80 backdrop-blur-sm"
              onClick={() => setOpen(false)}
            />
            <div className="relative z-10 w-full max-w-lg max-h-full overflow-y-auto rounded-2xl border bg-card shadow-2xl">
              <div className="flex items-center justify-between px-5 py-4 border-b bg-muted/30">
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 rounded-lg bg-primary/10">
                    <Laptop className="w-4 h-4 text-primary" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold leading-tight">
                      Download on your own device
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Uses your own internet connection, so YouTube blocks far
                      less
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setOpen(false)}
                  aria-label="Close"
                  className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 flex flex-col gap-4">
                <ol className="flex flex-col gap-2">
                  {steps.map((step, i) => (
                    <li key={i} className="flex items-start gap-2.5">
                      <span className="shrink-0 w-5 h-5 rounded-full bg-muted text-muted-foreground text-xs font-semibold flex items-center justify-center mt-0.5">
                        {i + 1}
                      </span>
                      <p className="text-sm flex-1 leading-relaxed">{step}</p>
                    </li>
                  ))}
                </ol>

                <div className="flex items-center gap-2 rounded-lg border bg-background px-3 py-2">
                  <code className="flex-1 min-w-0 text-xs font-mono break-all">
                    {cmd}
                  </code>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={copy}
                    aria-label="Copy command"
                    className="shrink-0 h-7 w-7"
                  >
                    {copied ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-green-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </Button>
                </div>

                <p className="text-xs text-muted-foreground leading-relaxed flex items-start gap-1.5">
                  <Info className="w-3 h-3 shrink-0 mt-0.5" />
                  Desktop only. Works in Chrome, Edge and Firefox; Safari may
                  block it. The helper only accepts requests from this site and
                  only talks to YouTube.
                </p>

                {on && (
                  <p className="text-xs text-green-600 dark:text-green-400 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Connected —
                    downloads now run on your device.
                  </p>
                )}
                {failed && (
                  <p className="text-xs text-destructive flex items-start gap-1.5">
                    <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    Couldn't reach the helper. Check that the command above is
                    still running (and that you allowed the browser prompt),
                    then try again.
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 px-5 py-4 border-t bg-muted/20">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={disconnect}
                  disabled={!on}
                  className="text-muted-foreground"
                >
                  Disconnect
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setOpen(false)}
                  >
                    Close
                  </Button>
                  <Button
                    size="sm"
                    onClick={connect}
                    disabled={checking}
                    className="gap-1.5"
                  >
                    {checking && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    )}
                    {on ? "Re-check" : "Connect"}
                  </Button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
