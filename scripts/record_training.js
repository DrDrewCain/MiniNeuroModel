#!/usr/bin/env node
"use strict";
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TERMINAL = new Set(["completed", "interrupted", "stopped"]);
const FRAME_FILE = /^frame-(\d+)\.jpg$/;
const DEFAULTS = {
  url: "http://127.0.0.1:7462/",
  out: path.join(os.homedir(), "ProjectScone/bench-runs/edge-live-20261213/training-08-frames"),
  interval: 10,
  width: 1920,
  height: 1080,
  quality: 82,
  chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  limit: 0,
  minfreegb: 4,
};
const GIGABYTE = 1024 ** 3;

function parseArguments(argv) {
  const options = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, "");
    if (!(key in DEFAULTS) || argv[i + 1] === undefined) throw new Error(`Unknown or incomplete option ${argv[i]}`);
    options[key] = typeof DEFAULTS[key] === "number" ? Number(argv[i + 1]) : argv[i + 1];
  }
  if (!(options.interval > 0) || !(options.limit >= 0)) throw new Error("--interval must be positive");
  const target = new URL(options.url);
  if (target.hostname !== "127.0.0.1") throw new Error("Only 127.0.0.1 pages can be recorded");
  return options;
}

function freeBytes(directory) {
  const stats = fs.statfsSync(directory);
  return stats.bavail * stats.bsize;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const frameName = (index) => `frame-${String(index).padStart(5, "0")}.jpg`;

function loadIndex(directory) {
  const file = path.join(directory, "frames.json");
  let saved = { frames: [], final: false };
  try {
    saved = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  const known = new Map((saved.frames || []).map((entry) => [entry.file, entry]));
  const frames = fs.readdirSync(directory)
    .filter((name) => FRAME_FILE.test(name))
    .sort()
    .map((name) => known.get(name) || {
      index: Number(FRAME_FILE.exec(name)[1]),
      file: name,
      captured_at: fs.statSync(path.join(directory, name)).mtime.toISOString(),
      step: null,
    });
  return { frames, final: Boolean(saved.final) };
}

function saveIndex(directory, index, options) {
  const file = path.join(directory, "frames.json");
  const partial = `${file}.partial`;
  const body = {
    url: options.url,
    interval_seconds: options.interval,
    width: options.width,
    height: options.height,
    final: index.final,
    count: index.frames.length,
    frames: index.frames,
  };
  fs.writeFileSync(partial, JSON.stringify(body));
  fs.renameSync(partial, file);
}

class Page {
  constructor(socket) {
    this.socket = socket;
    this.counter = 0;
    this.pending = new Map();
    this.closed = false;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    });
    socket.addEventListener("close", () => this.fail(new Error("DevTools connection closed")));
    socket.addEventListener("error", () => this.fail(new Error("DevTools connection failed")));
  }

  fail(error) {
    this.closed = true;
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  send(method, params = {}, timeout = 30000) {
    if (this.closed) return Promise.reject(new Error("DevTools connection closed"));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeout);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error("Page script failed");
    return result.result.value;
  }
}

async function waitForPort(profile, chrome) {
  const file = path.join(profile, "DevToolsActivePort");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (chrome.exitCode !== null) throw new Error("Chrome exited during startup");
    try {
      const [port] = fs.readFileSync(file, "utf8").split("\n");
      if (Number(port) > 0) return Number(port);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await sleep(200);
  }
  throw new Error("Chrome did not open its DevTools port");
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => resolve(socket), { once: true });
    socket.addEventListener("error", () => reject(new Error("Cannot reach Chrome DevTools")), { once: true });
  });
}

async function launch(options, profile) {
  fs.rmSync(path.join(profile, "DevToolsActivePort"), { force: true });
  const chrome = spawn(options.chrome, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--remote-allow-origins=http://127.0.0.1",
    "--disable-gpu",
    "--disable-3d-apis",
    "--disable-webgl",
    "--force-device-scale-factor=1",
    `--window-size=${options.width},${options.height}`,
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-component-update",
    "--disable-background-networking",
    "--disable-breakpad",
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--renderer-process-limit=1",
    "--js-flags=--max-old-space-size=96",
    "about:blank",
  ], { stdio: "ignore" });
  const port = await waitForPort(profile, chrome);
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
  const target = await created.json();
  const page = new Page(await connect(target.webSocketDebuggerUrl));
  await page.send("Page.enable");
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: options.width, height: options.height, deviceScaleFactor: 1, mobile: false,
  });
  await page.send("Page.navigate", { url: options.url });
  return { chrome, page };
}

async function pageReady(page) {
  return (await page.evaluate("window.__monitorReady===true")) === true;
}

async function waitReady(page, attempts) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await pageReady(page)) return true;
    await sleep(500);
  }
  return false;
}

async function runState(options) {
  try {
    const response = await fetch(new URL("history.json", options.url), { signal: AbortSignal.timeout(5000) });
    const data = await response.json();
    return typeof data.state === "string" ? data.state : null;
  } catch (error) {
    return null;
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  fs.mkdirSync(options.out, { recursive: true });
  const profile = path.join(os.tmpdir(), "minimac-training-recorder-profile");
  fs.mkdirSync(profile, { recursive: true });
  try { execFileSync("pkill", ["-f", `--user-data-dir=${profile}`], { stdio: "ignore" }); } catch (error) { }
  const index = loadIndex(options.out);
  let session = null;
  let stopping = false;
  let wake = null;
  const stop = () => { stopping = true; if (wake) wake(); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const closeBrowser = () => {
    if (!session) return;
    session.page.fail(new Error("closing"));
    try { session.page.socket.close(); } catch (error) { }
    session.chrome.kill("SIGKILL");
    session = null;
  };
  process.on("exit", closeBrowser);

  if (index.final && TERMINAL.has(await runState(options))) {
    console.log("Run already finished and recorded.");
    return;
  }
  index.final = false;
  console.log(`Recording ${options.url} every ${options.interval}s into ${options.out}; next frame ${index.frames.length}`);

  let next = Date.now();
  let captured = 0;
  while (!stopping && !(options.limit && captured >= options.limit)) {
    const free = freeBytes(options.out);
    if (free < options.minfreegb * GIGABYTE) {
      console.log(`${new Date().toISOString()} stopping capture: ${(free / GIGABYTE).toFixed(2)} GB free is below the ${options.minfreegb} GB limit`);
      break;
    }
    const state = await runState(options);
    const finished = state !== null && TERMINAL.has(state);
    try {
      if (!session) session = await launch(options, profile);
      if (!(await waitReady(session.page, finished ? 40 : 10))) throw new Error("Page is not showing data");
      if (finished) await sleep(4500);
      const shot = await session.page.send("Page.captureScreenshot", {
        format: "jpeg", quality: options.quality, fromSurface: true,
      });
      const number = index.frames.length ? index.frames[index.frames.length - 1].index + 1 : 0;
      const name = frameName(number);
      const when = new Date().toISOString();
      const step = await session.page.evaluate("document.getElementById('step').textContent");
      fs.writeFileSync(path.join(options.out, name), Buffer.from(shot.data, "base64"));
      index.frames.push({ index: number, file: name, captured_at: when, step, state });
      index.final = finished;
      saveIndex(options.out, index, options);
      captured += 1;
      console.log(`${when} ${name} step ${step} ${state}`);
    } catch (error) {
      console.error(`${new Date().toISOString()} skipped: ${error.message}`);
      closeBrowser();
    }
    if (finished && index.final) break;
    next = Date.now() + options.interval * 1000;
    await new Promise((resolve) => { wake = resolve; setTimeout(resolve, Math.max(0, next - Date.now())); });
    wake = null;
  }
  closeBrowser();
  saveIndex(options.out, index, options);
  console.log(`Stopped after ${captured} new frames; ${index.frames.length} in total.`);
}

main().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(1); });
