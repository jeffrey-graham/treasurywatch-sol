#!/usr/bin/env node
/**
 * TreasuryWatch Sol — Pure Node 22 Zero-Dependency HTTP Server
 * Serves docs/, /api/status, /api/dataset (60s cached CoinGecko Analyst live refresh with graceful fallback),
 * and /api/share-card.svg?sol=<price>&apy=<apy> (live 1200x630 editorial SVG share card).
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_STAKING_APY_PCT,
  buildShareCardSvg,
  clamp,
  safeNum,
} from "./docs/lib/risk_engine.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DOCS_DIR = path.join(__dirname, "docs");
const DEFAULT_DATASET_PATH = path.join(DEFAULT_DOCS_DIR, "data", "treasury_dataset.json");
const COINGECKO_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const CACHE_TTL_MS = 60_000;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
};

function readCoinGeckoKey() {
  const envKey = String(process.env.COINGECKO_API_KEY || "").trim();
  if (envKey) return envKey;
  const keyFile = path.join(os.homedir(), ".config", "coingecko", "analyst_api_key");
  try {
    const fileKey = fs.readFileSync(keyFile, "utf8").trim();
    return fileKey || null;
  } catch {
    return null;
  }
}

async function fetchJsonWithTimeout(url, headers = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function mergeLiveRefresh(baseDataset, liveSpot, liveSolTreasury) {
  const cloned = structuredClone(baseDataset);
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  for (const cid of ["solana", "bitcoin", "ethereum"]) {
    const s = liveSpot?.[cid];
    if (s && Number.isFinite(Number(s.usd)) && Number(s.usd) > 0 && cloned.market_stats?.[cid]) {
      cloned.market_stats[cid].spot_usd = Math.round(Number(s.usd) * 10000) / 10000;
      if (Number.isFinite(Number(s.usd_market_cap))) {
        cloned.market_stats[cid].market_cap_usd = Math.round(Number(s.usd_market_cap) * 100) / 100;
      }
      if (Number.isFinite(Number(s.usd_24h_change))) {
        cloned.market_stats[cid].change_24h_pct = Math.round(Number(s.usd_24h_change) * 1000) / 1000;
      }
      const hi = safeNum(cloned.market_stats[cid].high_365d_usd, 0);
      if (hi > 0) {
        cloned.market_stats[cid].drawdown_from_365d_high_pct =
          Math.round((Number(s.usd) / hi - 1) * 10000) / 100;
      }
    }
  }

  const solSpot = safeNum(cloned.market_stats?.solana?.spot_usd, 55.94);

  // Optionally update holdings from live public treasury summary if matched by symbol
  const liveBySymbol = new Map();
  if (Array.isArray(liveSolTreasury?.companies)) {
    for (const c of liveSolTreasury.companies) {
      const sym = String(c?.symbol || "").trim().toUpperCase();
      if (sym) liveBySymbol.set(sym, c);
    }
  }

  let totCost = 0;
  let totVal = 0;
  let totHoldings = 0;
  let uwCount = 0;

  for (const comp of cloned.solana_companies || []) {
    const liveRow = liveBySymbol.get(String(comp.symbol || "").trim().toUpperCase());
    const prevHoldings = safeNum(comp.holdings_sol, 0);
    if (liveRow && Number.isFinite(Number(liveRow.total_holdings))) {
      comp.holdings_sol = Math.round(Number(liveRow.total_holdings) * 100) / 100;
    }
    const holdings = safeNum(comp.holdings_sol, 0);
    if (holdings > 0) {
      const liveEntryUsd = safeNum(liveRow?.total_entry_value_usd, 0);
      if (liveEntryUsd > 0 && comp.basis_mode === "disclosed") {
        comp.disclosed_entry_value_usd = Math.round(liveEntryUsd * 100) / 100;
        comp.effective_cost_basis_usd = comp.disclosed_entry_value_usd;
        comp.effective_avg_cost_per_sol = Math.round((liveEntryUsd / holdings) * 100) / 100;
      } else if (
        Math.abs(holdings - prevHoldings) > 0.01 &&
        safeNum(comp.effective_avg_cost_per_sol, 0) > 0
      ) {
        comp.effective_cost_basis_usd =
          Math.round(holdings * safeNum(comp.effective_avg_cost_per_sol, 0) * 100) / 100;
      }

      const curVal = holdings * solSpot;
      comp.current_value_usd = Math.round(curVal * 100) / 100;
      totHoldings += holdings;
      totVal += curVal;
      if (comp.market_cap_usd > 0 && curVal > 0) {
        comp.mnav_ratio = Math.round((comp.market_cap_usd / curVal) * 1000) / 1000;
      }
      if (safeNum(comp.effective_cost_basis_usd, 0) > 0) {
        const cost = safeNum(comp.effective_cost_basis_usd, 0);
        totCost += cost;
        comp.unrealized_pnl_usd = Math.round((curVal - cost) * 100) / 100;
        comp.unrealized_pnl_pct = Math.round((curVal / cost - 1) * 10000) / 100;
        if (curVal < cost) uwCount += 1;
      }
    } else {
      comp.current_value_usd = 0;
      comp.mnav_ratio = null;
    }
  }

  if (cloned.solana_summary) {
    cloned.solana_summary.total_holdings_sol = Math.round(totHoldings * 100) / 100;
    cloned.solana_summary.total_value_usd = Math.round(totVal * 100) / 100;
    cloned.solana_summary.aggregate_cost_basis_usd = Math.round(totCost * 100) / 100;
    cloned.solana_summary.aggregate_tracked_value_usd = Math.round(totVal * 100) / 100;
    cloned.solana_summary.weighted_avg_entry_per_sol =
      totHoldings > 0 ? Math.round((totCost / totHoldings) * 100) / 100 : 0;
    cloned.solana_summary.underwater_companies = uwCount;
    cloned.solana_summary.aggregate_unrealized_pnl_usd = Math.round((totVal - totCost) * 100) / 100;
    cloned.solana_summary.aggregate_unrealized_pnl_pct =
      totCost > 0 ? Math.round(((totVal - totCost) / totCost) * 10000) / 100 : 0;
  }

  cloned.live_refreshed_at_utc = nowIso;
  return cloned;
}

export function createTreasuryServer({
  docsDir = DEFAULT_DOCS_DIR,
  datasetPath = DEFAULT_DATASET_PATH,
  offline = false,
  cacheTtlMs = CACHE_TTL_MS,
} = {}) {
  const resolvedDocsDir = path.resolve(docsDir);
  const bundledDataset = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
  const apiKey = offline ? null : readCoinGeckoKey();

  const cache = {
    dataset: bundledDataset,
    fetchedAtMs: 0,
    liveRefreshed: false,
  };

  async function getDataset(forceOffline = false) {
    if (offline || forceOffline || !apiKey) {
      return { dataset: bundledDataset, liveRefreshed: false, source: "bundled-snapshot" };
    }
    const now = Date.now();
    if (cache.fetchedAtMs > 0 && now - cache.fetchedAtMs < cacheTtlMs) {
      return {
        dataset: cache.dataset,
        liveRefreshed: cache.liveRefreshed,
        source: cache.liveRefreshed ? "live-cache" : "snapshot-fallback",
      };
    }

    try {
      const headers = {
        "x-cg-pro-api-key": apiKey,
        Accept: "application/json",
        "User-Agent": "TreasuryWatchSol-Server/1.0",
      };
      const [liveSpot, liveSolTr] = await Promise.all([
        fetchJsonWithTimeout(
          `${COINGECKO_PRO_BASE}/simple/price?ids=solana,bitcoin,ethereum&vs_currencies=usd&include_market_cap=true&include_24hr_change=true`,
          headers,
          7000
        ),
        fetchJsonWithTimeout(`${COINGECKO_PRO_BASE}/companies/public_treasury/solana`, headers, 7000),
      ]);

      cache.dataset = mergeLiveRefresh(bundledDataset, liveSpot, liveSolTr);
      cache.fetchedAtMs = now;
      cache.liveRefreshed = true;
      return { dataset: cache.dataset, liveRefreshed: true, source: "live-coingecko" };
    } catch {
      cache.dataset = bundledDataset;
      cache.fetchedAtMs = now;
      cache.liveRefreshed = false;
      return { dataset: bundledDataset, liveRefreshed: false, source: "snapshot-fallback" };
    }
  }

  function sendJson(res, status, payload, extraHeaders = {}, method = "GET") {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      ...extraHeaders,
    });
    res.end(method === "HEAD" ? "" : body);
  }

  function resolveSafeStaticPath(rawPathname) {
    let decoded;
    try {
      decoded = decodeURIComponent(rawPathname);
    } catch {
      return null;
    }
    if (decoded.includes("\0") || decoded.includes("\\") || decoded.includes("..")) {
      return null;
    }
    const cleanRel = decoded.replace(/^\/+/, "");
    const targetRel = cleanRel === "" ? "index.html" : cleanRel;
    const segments = targetRel.split("/");
    if (segments.some((seg) => seg === ".." || seg.startsWith("."))) {
      return null;
    }

    const fullPath = path.resolve(resolvedDocsDir, targetRel);
    if (fullPath !== resolvedDocsDir && !fullPath.startsWith(resolvedDocsDir + path.sep)) {
      return null;
    }
    return fullPath;
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: "Method Not Allowed" }, {}, method);
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || "/", "http://localhost");
    } catch {
      sendJson(res, 400, { ok: false, error: "Bad Request" }, {}, method);
      return;
    }

    const pathname = parsedUrl.pathname;

    // 1. GET /api/status
    if (pathname === "/api/status") {
      const ageSec =
        cache.fetchedAtMs > 0 ? Math.max(0, Math.round((Date.now() - cache.fetchedAtMs) / 1000)) : null;
      sendJson(
        res,
        200,
        {
          ok: true,
          service: "treasurywatch-sol",
          mode: "local-node",
          coingecko_key_configured: Boolean(apiKey),
          live_refreshed: cache.liveRefreshed,
          cache_age_sec: ageSec,
          dataset_generated_at_utc: cache.dataset.generated_at_utc,
          sol_spot_usd: safeNum(cache.dataset?.market_stats?.solana?.spot_usd, 55.94),
        },
        {},
        method
      );
      return;
    }

    // 2. GET /api/dataset
    if (pathname === "/api/dataset") {
      const forceOffline = parsedUrl.searchParams.get("offline") === "1";
      const { dataset, source } = await getDataset(forceOffline);
      sendJson(res, 200, dataset, { "X-TreasuryWatch-Source": source }, method);
      return;
    }

    // 3. GET /api/share-card.svg?sol=<price>&apy=<apy>
    if (pathname === "/api/share-card.svg") {
      const forceOffline = parsedUrl.searchParams.get("offline") === "1";
      const { dataset } = await getDataset(forceOffline);
      const defaultSpot = safeNum(dataset?.market_stats?.solana?.spot_usd, 55.94);
      const defaultApy = safeNum(
        dataset?.mainnet_staking?.estimated_native_staking_apy_pct,
        DEFAULT_STAKING_APY_PCT
      );

      const solParam = parsedUrl.searchParams.get("sol");
      const apyParam = parsedUrl.searchParams.get("apy");
      const solPrice =
        solParam !== null &&
        solParam.trim() !== "" &&
        Number.isFinite(Number(solParam)) &&
        Number(solParam) > 0
          ? clamp(Number(solParam), 1, 10000)
          : defaultSpot;
      const apyPct =
        apyParam !== null &&
        apyParam.trim() !== "" &&
        Number.isFinite(Number(apyParam)) &&
        Number(apyParam) >= 0
          ? clamp(Number(apyParam), 0, 50)
          : defaultApy;

      const svg = buildShareCardSvg(dataset, solPrice, apyPct);
      res.writeHead(200, {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(svg)),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=60",
      });
      res.end(method === "HEAD" ? "" : svg);
      return;
    }

    // 4. Static files under docs/ with path-traversal protection
    const fullPath = resolveSafeStaticPath(pathname);
    if (!fullPath) {
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      });
      res.end("Forbidden");
      return;
    }

    let filePath = fullPath;
    try {
      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
      const data = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
      });
      res.end(method === "HEAD" ? "" : data);
    } catch {
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      });
      res.end("Not Found");
    }
  });

  return server;
}

// Run standalone if invoked directly
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT) || 3090;
  const host = process.env.HOST || "127.0.0.1";
  const server = createTreasuryServer();
  server.listen(port, host, () => {
    console.log(`TreasuryWatch Sol listening at http://${host}:${port}/`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
