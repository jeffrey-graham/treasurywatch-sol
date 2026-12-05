#!/usr/bin/env node
/**
 * TreasuryWatch Sol — Zero-Dependency Headless Chrome CDP E2E Verification Suite
 * Uses native Node 22 WebSocket + fetch against Chrome DevTools Protocol.
 * Verifies Desktop (1440x900), Mobile (390x844), Embed Modes (?embed=ladder|card|mnav),
 * Interactive Flows, and GitHub Pages Subpath Simulation (/treasurywatch-sol/).
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTreasuryServer } from "../server.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");
const DOCS_DIR = path.join(PROJECT_ROOT, "docs");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
};

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function createStaticSubpathServer(prefix = "/treasurywatch-sol") {
  return http.createServer((req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const p = parsed.pathname;
    if (!p.startsWith(prefix + "/") && p !== prefix) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found (outside GitHub Pages subpath)");
      return;
    }
    let rel = p.slice(prefix.length).replace(/^\/+/, "");
    if (!rel) rel = "index.html";
    const full = path.resolve(DOCS_DIR, rel);
    if (!full.startsWith(DOCS_DIR + path.sep) && full !== DOCS_DIR) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    try {
      const data = fs.readFileSync(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("Not Found");
    }
  });
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onErr = (err) => {
        cleanup();
        reject(new Error(`CDP WebSocket error: ${err?.message || err}`));
      };
      const cleanup = () => {
        this.ws.removeEventListener("open", onOpen);
        this.ws.removeEventListener("error", onErr);
      };
      this.ws.addEventListener("open", onOpen);
      this.ws.addEventListener("error", onErr);
    });

    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method) || [];
        for (const fn of handlers) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page evaluation error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    if (this.ws && this.ws.readyState <= 1) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
  }
}

async function launchHeadlessChrome(chromeBin, userDataDir) {
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-background-networking",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ];
  const proc = spawn(chromeBin, args, { stdio: ["ignore", "pipe", "pipe"] });

  const wsBrowserUrl = await new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools endpoint. stderr:\n${stderrBuf}`));
    }, 15_000);

    const onData = (chunk) => {
      stderrBuf += chunk.toString("utf8");
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    proc.stderr.on("data", onData);
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (${code}). stderr:\n${stderrBuf}`));
    });
  });

  const debugOrigin = wsBrowserUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
  const targetsRes = await fetch(`${debugOrigin}/json/list`);
  const targets = await targetsRes.json();
  const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (!pageTarget) {
    throw new Error("Could not locate Chrome page debugging target");
  }
  return { proc, pageWsUrl: pageTarget.webSocketDebuggerUrl };
}

async function terminateProcess(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, 1500);
    proc.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
  });
}

async function waitForCondition(cdp, expr, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.evaluate(expr);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for page condition: ${expr}`);
}

export async function runChromeE2E({ saveScreenshots = false } = {}) {
  const chromeBin = findChromeBinary();
  assert.ok(chromeBin, "Google Chrome / Chromium binary is required for headless E2E verification");

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-chrome-"));
  const screenshotsDir = path.join(PROJECT_ROOT, "screenshots");
  if (saveScreenshots) fs.mkdirSync(screenshotsDir, { recursive: true });

  const appServer = createTreasuryServer({ offline: true });
  const subpathServer = createStaticSubpathServer("/treasurywatch-sol");

  let chromeProc = null;
  let cdp = null;

  try {
    await new Promise((resolve) => appServer.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve) => subpathServer.listen(0, "127.0.0.1", resolve));

    const appPort = appServer.address().port;
    const subpathPort = subpathServer.address().port;
    const appBaseUrl = `http://127.0.0.1:${appPort}`;
    const subpathUrl = `http://127.0.0.1:${subpathPort}/treasurywatch-sol/`;

    const launched = await launchHeadlessChrome(chromeBin, userDataDir);
    chromeProc = launched.proc;
    cdp = new CdpSession(launched.pageWsUrl);
    await cdp.connect();

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");

    let consoleErrors = [];
    let pageExceptions = [];
    let failedRequests = [];
    let badHttpResponses = [];
    let requestedUrls = [];

    const resetMonitors = () => {
      consoleErrors = [];
      pageExceptions = [];
      failedRequests = [];
      badHttpResponses = [];
      requestedUrls = [];
    };

    cdp.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") {
        consoleErrors.push(p.args.map((a) => a.value ?? a.description).join(" "));
      }
    });
    cdp.on("Runtime.exceptionThrown", (p) => {
      pageExceptions.push(p.exceptionDetails?.text || JSON.stringify(p.exceptionDetails));
    });
    cdp.on("Network.requestWillBeSent", (p) => {
      requestedUrls.push(p.request.url);
    });
    cdp.on("Network.loadingFailed", (p) => {
      if (!p.canceled) failedRequests.push(`${p.errorText} (${p.type})`);
    });
    cdp.on("Network.responseReceived", (p) => {
      if (p.response.status >= 400) {
        badHttpResponses.push(`${p.response.status} ${p.response.url}`);
      }
    });

    async function loadAndSettle(url, width, height, mobile = false, waitExpr) {
      resetMonitors();
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
      await cdp.send("Page.navigate", { url });
      await waitForCondition(cdp, waitExpr, 10_000);
      await new Promise((r) => setTimeout(r, 350));
    }

    // === 1. DESKTOP 1440x900 ===
    await loadAndSettle(
      `${appBaseUrl}/`,
      1440,
      900,
      false,
      `Boolean(document.querySelector("#chart-ladder svg") && document.querySelectorAll("#ledger-table-body tr").length === 24)`
    );

    const desktopCheck = await cdp.evaluate(`(() => ({
      headline: document.getElementById("hero-headline")?.textContent || "",
      kpiValue: document.getElementById("kpi-value")?.textContent || "",
      kpiPnl: document.getElementById("kpi-pnl")?.textContent || "",
      kpiMnav: document.getElementById("kpi-mnav")?.textContent || "",
      kpiStaking: document.getElementById("kpi-staking")?.textContent || "",
      ladderSvgCount: document.querySelectorAll("#chart-ladder svg").length,
      accumSvgCount: document.querySelectorAll("#chart-accumulation svg").length,
      mnavSvgCount: document.querySelectorAll("#chart-mnav svg").length,
      ledgerRows: document.querySelectorAll("#ledger-table-body tr").length,
      validationRows: document.querySelectorAll("#validation-table-body tr").length,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }))()`);

    assert.equal(consoleErrors.length, 0, `Desktop console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageExceptions.length, 0, `Desktop exceptions: ${pageExceptions.join("; ")}`);
    assert.equal(failedRequests.length, 0, `Desktop failed requests: ${failedRequests.join("; ")}`);
    assert.equal(badHttpResponses.length, 0, `Desktop HTTP>=400: ${badHttpResponses.join("; ")}`);
    assert.ok(desktopCheck.scrollWidth <= desktopCheck.innerWidth, `Desktop overflow: ${desktopCheck.scrollWidth} > ${desktopCheck.innerWidth}`);
    assert.equal(desktopCheck.ladderSvgCount, 1);
    assert.equal(desktopCheck.accumSvgCount, 1);
    assert.equal(desktopCheck.mnavSvgCount, 1);
    assert.equal(desktopCheck.ledgerRows, 24);
    assert.equal(desktopCheck.validationRows, 8);
    assert.match(desktopCheck.headline, /All 22 Active Holders Underwater/i);
    assert.match(desktopCheck.kpiValue, /\$1\.05B/);
    assert.match(desktopCheck.kpiMnav, /0\.50×/);

    if (saveScreenshots) {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(screenshotsDir, "desktop-1440x900.png"), Buffer.from(shot.data, "base64"));
      await cdp.evaluate(`document.getElementById("accum-heading").scrollIntoView({ behavior: "instant", block: "start" })`);
      await new Promise((r) => setTimeout(r, 120));
      const shotCharts = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(screenshotsDir, "desktop-charts-2-3.png"), Buffer.from(shotCharts.data, "base64"));
      await cdp.evaluate(`window.scrollTo(0, 0)`);
      await new Promise((r) => setTimeout(r, 80));
    }

    // Interactive Scenario Pills ($250 Peak -> all profitable!)
    await cdp.evaluate(`document.querySelector('[data-scenario="peak"]').click()`);
    await new Promise((r) => setTimeout(r, 150));
    const peakState = await cdp.evaluate(`({
      headline: document.getElementById("hero-headline")?.textContent || "",
      kpiPnl: document.getElementById("kpi-pnl")?.textContent || "",
      kpiStaking: document.getElementById("kpi-staking")?.textContent || ""
    })`);
    assert.match(peakState.headline, /All 22 Corporate Treasuries Turn Profitable/i);
    assert.ok(peakState.kpiPnl.startsWith("+$"), `Expected positive PnL at $250, got ${peakState.kpiPnl}`);
    assert.equal(peakState.kpiStaking, "0.0 yrs");

    // Back to Live Spot + Filter Pure-Play DATs + Inspect SKYA.US Exited Provenance
    await cdp.evaluate(`document.querySelector('[data-scenario="spot"]').click()`);
    await cdp.evaluate(`document.querySelector('[data-cohort="Pure-Play DAT"]').click()`);
    await new Promise((r) => setTimeout(r, 100));
    const purePlayCount = await cdp.evaluate(`document.querySelectorAll("#ledger-table-body tr").length`);
    assert.equal(purePlayCount, 7, `Expected 7 pure-play DATs, got ${purePlayCount}`);

    await cdp.evaluate(`document.querySelector('[data-cohort="Exited (0 SOL)"]').click()`);
    await new Promise((r) => setTimeout(r, 100));
    const exitedCheck = await cdp.evaluate(`(() => {
      const rows = document.querySelectorAll("#ledger-table-body tr");
      rows[rows.length - 1].click();
      return {
        rowCount: rows.length,
        inspectorVisible: !document.getElementById("provenance-inspector").hidden,
        inspectorTitle: document.getElementById("inspector-title")?.textContent || "",
        filingLinks: Array.from(document.querySelectorAll("#inspector-tx-body a.tw-filing-link")).map(a => ({
          href: a.href,
          target: a.target,
          rel: a.rel
        }))
      };
    })()`);
    assert.equal(exitedCheck.rowCount, 2);
    assert.equal(exitedCheck.inspectorVisible, true);
    assert.ok(exitedCheck.filingLinks.length >= 2);
    for (const lnk of exitedCheck.filingLinks) {
      assert.match(lnk.href, /^https:\/\//);
      assert.equal(lnk.target, "_blank");
      assert.equal(lnk.rel, "noopener noreferrer");
    }

    // Open Embed & Share Modal and verify 1200x630 Share Card preview + Substack Note + X Thread
    await cdp.evaluate(`document.getElementById("open-share-btn").click()`);
    await waitForCondition(
      cdp,
      `(() => { const img = document.getElementById("share-card-preview"); return img && img.complete && img.naturalWidth === 1200; })()`,
      5000
    );
    const shareCheck = await cdp.evaluate(`({
      modalVisible: !document.getElementById("share-modal-backdrop").hidden,
      imgW: document.getElementById("share-card-preview").naturalWidth,
      imgH: document.getElementById("share-card-preview").naturalHeight,
      embedCode: document.getElementById("embed-code-box").value,
      noteLen: document.getElementById("substack-note-box").value.length,
      threadLen: document.getElementById("x-thread-box").value.length
    })`);
    assert.equal(shareCheck.modalVisible, true);
    assert.equal(shareCheck.imgW, 1200);
    assert.equal(shareCheck.imgH, 630);
    assert.match(shareCheck.embedCode, /\?embed=ladder/);
    assert.ok(shareCheck.noteLen > 600);
    assert.ok(shareCheck.threadLen > 500);

    if (saveScreenshots) {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(screenshotsDir, "desktop-share-modal.png"), Buffer.from(shot.data, "base64"));
    }
    await cdp.evaluate(`document.getElementById("close-share-btn").click()`);

    // === 2. MOBILE 390x844 ===
    await loadAndSettle(
      `${appBaseUrl}/`,
      390,
      844,
      true,
      `Boolean(document.querySelector("#chart-ladder svg") && document.querySelectorAll("#ledger-table-body tr").length === 24)`
    );
    const mobileCheck = await cdp.evaluate(`({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      ledgerRows: document.querySelectorAll("#ledger-table-body tr").length
    })`);
    assert.equal(consoleErrors.length, 0, `Mobile console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageExceptions.length, 0, `Mobile exceptions: ${pageExceptions.join("; ")}`);
    assert.equal(failedRequests.length, 0, `Mobile failed requests: ${failedRequests.join("; ")}`);
    assert.equal(badHttpResponses.length, 0, `Mobile HTTP>=400: ${badHttpResponses.join("; ")}`);
    assert.ok(mobileCheck.scrollWidth <= mobileCheck.innerWidth, `Mobile overflow: ${mobileCheck.scrollWidth} > ${mobileCheck.innerWidth}`);
    assert.equal(mobileCheck.ledgerRows, 24);

    if (saveScreenshots) {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(screenshotsDir, "mobile-390x844.png"), Buffer.from(shot.data, "base64"));
    }

    // === 3. EMBED MODES (?embed=ladder, ?embed=card, ?embed=mnav) ===
    for (const mode of ["ladder", "card", "mnav"]) {
      await loadAndSettle(
        `${appBaseUrl}/?embed=${mode}`,
        780,
        660,
        false,
        `Boolean(!document.getElementById("embed-root").hidden && document.querySelector(".tw-embed-footer"))`
      );
      const embedCheck = await cdp.evaluate(`({
        shellHidden: document.getElementById("app-shell").hidden,
        embedVisible: !document.getElementById("embed-root").hidden,
        footerText: document.querySelector(".tw-embed-footer")?.textContent || "",
        hasSvg: document.querySelectorAll("#embed-root svg").length,
        hasKpi: document.querySelectorAll("#embed-root .tw-kpi-card").length,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      })`);
      assert.equal(consoleErrors.length, 0, `Embed ${mode} console errors: ${consoleErrors.join("; ")}`);
      assert.equal(pageExceptions.length, 0, `Embed ${mode} exceptions: ${pageExceptions.join("; ")}`);
      assert.equal(failedRequests.length, 0, `Embed ${mode} failed requests: ${failedRequests.join("; ")}`);
      assert.equal(badHttpResponses.length, 0, `Embed ${mode} HTTP>=400: ${badHttpResponses.join("; ")}`);
      assert.equal(embedCheck.shellHidden, true);
      assert.equal(embedCheck.embedVisible, true);
      assert.match(embedCheck.footerText, /Powered by TreasuryWatch Sol · CoinGecko Data/);
      assert.ok(embedCheck.scrollWidth <= embedCheck.innerWidth, `Embed ${mode} overflow: ${embedCheck.scrollWidth} > ${embedCheck.innerWidth}`);
      if (mode === "card") assert.equal(embedCheck.hasKpi, 4);
      else assert.equal(embedCheck.hasSvg, 1);

      if (saveScreenshots && mode === "ladder") {
        const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(path.join(screenshotsDir, "embed-ladder.png"), Buffer.from(shot.data, "base64"));
      }
    }

    // === 4. GITHUB PAGES SUBPATH SIMULATION (/treasurywatch-sol/) ===
    await loadAndSettle(
      subpathUrl,
      1440,
      900,
      false,
      `Boolean(document.querySelector("#chart-ladder svg") && document.querySelectorAll("#ledger-table-body tr").length === 24)`
    );
    const ghCheck = await cdp.evaluate(`({
      ledgerRows: document.querySelectorAll("#ledger-table-body tr").length,
      svgCount: document.querySelectorAll("svg").length,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    })`);
    const apiProbes = requestedUrls.filter((u) => u.includes("/api/"));
    assert.equal(apiProbes.length, 0, `GitHub Pages subpath must NOT probe /api/*: ${apiProbes.join(", ")}`);
    assert.equal(consoleErrors.length, 0, `Subpath console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageExceptions.length, 0, `Subpath exceptions: ${pageExceptions.join("; ")}`);
    assert.equal(failedRequests.length, 0, `Subpath failed requests: ${failedRequests.join("; ")}`);
    assert.equal(badHttpResponses.length, 0, `Subpath HTTP>=400: ${badHttpResponses.join("; ")}`);
    assert.equal(ghCheck.ledgerRows, 24);
    assert.ok(ghCheck.svgCount >= 3);
    assert.ok(ghCheck.scrollWidth <= ghCheck.innerWidth);

    return {
      desktop: desktopCheck,
      mobile: mobileCheck,
      githubPagesSubpath: ghCheck,
    };
  } finally {
    if (cdp) cdp.close();
    await terminateProcess(chromeProc);
    await new Promise((r) => appServer.close(r));
    await new Promise((r) => subpathServer.close(r));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const saveScreenshots = process.env.SAVE_SCREENSHOTS === "1";
  runChromeE2E({ saveScreenshots })
    .then((summary) => {
      console.log("Headless Chrome E2E PASS:", JSON.stringify(summary));
    })
    .catch((err) => {
      console.error("Headless Chrome E2E FAIL:", err);
      process.exit(1);
    });
}
