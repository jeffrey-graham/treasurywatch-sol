/**
 * TreasuryWatch Sol — Comprehensive Automated Test Suite (Node 22 native node:test)
 * Covers: dataset schema integrity, 8-company validation accuracy, $20..$300 stress-test math,
 * staking breakeven formula, Pure-Play mNAV, deterministic 5-day block bootstrap,
 * editorial generators & 1200x630 Share Card SVG XML escaping, server.mjs HTTP + path-traversal,
 * static security scan, and headless Chrome E2E (desktop, mobile, embed, GitHub Pages subpath).
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildShareCardSvg,
  computeAccumulationStats,
  computeValidationMetrics,
  escapeXml,
  evaluateCompanyAtSolPrice,
  evaluatePortfolioAtSolPrice,
  generateWeeklyEditorialNote,
  generateXThread,
  reconstructPriceHistory365d,
  runBootstrapRecovery,
} from "../docs/lib/risk_engine.mjs";
import { createTreasuryServer } from "../server.mjs";
import { runChromeE2E } from "./e2e_chrome.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DATASET_PATH = path.join(ROOT, "docs", "data", "treasury_dataset.json");
const DATASET = JSON.parse(fs.readFileSync(DATASET_PATH, "utf8"));

test("1. Dataset schema integrity (24 companies, 22 tracked, 2 exited, 148 txs)", () => {
  assert.equal(DATASET.schema_version, "treasurywatch-sol/v1");
  assert.equal(DATASET.solana_companies.length, 24);
  assert.equal(DATASET.solana_summary.total_companies, 24);
  assert.equal(DATASET.solana_summary.tracked_basis_companies, 22);
  assert.equal(DATASET.solana_summary.disclosed_basis_companies, 8);
  assert.equal(DATASET.solana_summary.reconstructed_basis_companies, 14);
  assert.equal(DATASET.solana_summary.total_transactions_harvested, 148);

  const active = DATASET.solana_companies.filter((c) => c.holdings_sol > 0);
  const exited = DATASET.solana_companies.filter((c) => c.holdings_sol <= 0);
  assert.equal(active.length, 22);
  assert.equal(exited.length, 2);

  const txTotal = DATASET.solana_companies.reduce((s, c) => s + (c.transactions?.length || 0), 0);
  assert.equal(txTotal, 148);

  assert.equal(DATASET.market_stats.solana.daily_log_returns_365d.length, 365);
  assert.equal(DATASET.market_stats.solana.daily_series_180d.length, 180);
  assert.ok(DATASET.mainnet_staking.epoch > 0);
  assert.ok(DATASET.mainnet_staking.estimated_native_staking_apy_pct > 0);
  assert.ok(DATASET.cross_asset_benchmarks.bitcoin.total_companies > 100);
  assert.ok(DATASET.cross_asset_benchmarks.ethereum.total_companies > 20);

  // Verify 365d curve reconstruction matches exact 180d overlap closely
  const curve365 = reconstructPriceHistory365d(DATASET.market_stats.solana);
  assert.equal(curve365.length, 366);
  const last180 = DATASET.market_stats.solana.daily_series_180d.at(-1);
  assert.equal(curve365.at(-1)[1], last180[1]);
});

test("2. 8-company reconstruction validation accuracy (median <= 5%) & empty input edge case", () => {
  const val = computeValidationMetrics(DATASET.solana_companies);
  assert.equal(val.sample_size, 8);
  assert.equal(val.exact_match_count, 4);
  assert.ok(val.median_abs_error_pct <= 5.0, `Expected median <= 5%, got ${val.median_abs_error_pct}%`);
  assert.ok(val.median_abs_error_pct < 1.5, `Expected ~1.2% median error, got ${val.median_abs_error_pct}%`);
  assert.ok(val.value_weighted_abs_error_pct < 6.0);
  assert.equal(val.rows.length, 8);

  const emptyVal = computeValidationMetrics([]);
  assert.equal(emptyVal.sample_size, 0);
  assert.equal(emptyVal.median_abs_error_pct, 0);
  assert.deepEqual(emptyVal.rows, []);

  const acc = computeAccumulationStats(DATASET.solana_companies);
  assert.equal(acc.total_txs, 148);
  assert.ok(acc.pct_bought_at_or_above_150 > 70);
  assert.equal(acc.peak_quarter, "2025-Q3");
});

test("3. Stress-test math across $20..$300, linear scaling, monotonicity, and exited handling", () => {
  const prices = [20, 40, 55.94, 109.41, 120, 150, 185, 205, 250, 300];
  const results = prices.map((p) => evaluatePortfolioAtSolPrice(DATASET, p, 5.36));

  // Linear value scaling: value($200) === 10 * value($20)
  const p20 = evaluatePortfolioAtSolPrice(DATASET, 20, 5.36);
  const p200 = evaluatePortfolioAtSolPrice(DATASET, 200, 5.36);
  assert.ok(Math.abs(p200.total_value_usd - 10 * p20.total_value_usd) < 1.0);

  // At live spot $55.94: 22/22 active underwater, ~$1.05B value, ~-$2.42B PnL
  const live = results[2];
  assert.equal(live.active_companies, 22);
  assert.equal(live.exited_companies, 2);
  assert.equal(live.underwater_count, 22);
  assert.ok(live.total_value_usd > 1.0e9 && live.total_value_usd < 1.1e9);
  assert.ok(live.aggregate_pnl_usd < -2.35e9);

  // At $250 and $300: 0/22 underwater, all profitable
  assert.equal(results[8].underwater_count, 0);
  assert.equal(results[9].underwater_count, 0);
  assert.ok(results[8].aggregate_pnl_usd > 0);

  // Strict monotonicity across price sweep
  for (let i = 1; i < results.length; i++) {
    assert.ok(
      results[i].underwater_count <= results[i - 1].underwater_count,
      `underwater_count must be non-increasing from $${prices[i - 1]} to $${prices[i]}`
    );
    assert.ok(
      results[i].aggregate_pnl_usd > results[i - 1].aggregate_pnl_usd,
      `aggregate PnL must strictly increase from $${prices[i - 1]} to $${prices[i]}`
    );
    assert.ok(
      results[i].weighted_stress_score <= results[i - 1].weighted_stress_score,
      `weighted stress score must be non-increasing from $${prices[i - 1]} to $${prices[i]}`
    );
    for (const c of results[i].active_evaluated) {
      assert.ok(c.stress_score >= 0 && c.stress_score <= 100);
      const prevC = results[i - 1].active_evaluated.find((x) => x.symbol === c.symbol);
      assert.ok(
        c.stress_score <= prevC.stress_score + 1e-9,
        `${c.symbol} stress score increased from ${prevC.stress_score} to ${c.stress_score} at $${prices[i]}`
      );
    }
  }

  // Exited companies (SKYA.US & 3825.T)
  const skya = live.exited_evaluated.find((c) => c.symbol === "SKYA.US");
  const remix = live.exited_evaluated.find((c) => c.symbol === "3825.T");
  assert.ok(skya && remix);
  assert.equal(skya.value_at_price_usd, 0);
  assert.equal(skya.stress_score, null);
  assert.ok(skya.exited_summary.estimated_realized_pnl_usd < -100e6);
  assert.ok(remix.exited_summary.estimated_realized_pnl_usd > 300e3);
});

test("4. Staking-yield breakeven formula & edge cases (0% APY, profitable, underwater)", () => {
  const fwdi = DATASET.solana_companies.find((c) => c.symbol === "FWDI.US");
  const avg = fwdi.effective_avg_cost_per_sol; // 202.40
  const solPrice = 55.94;
  const apyPct = 5.36;

  const ev = evaluateCompanyAtSolPrice(fwdi, solPrice, apyPct);
  const expectedYrs = Math.log(avg / solPrice) / Math.log(1 + apyPct / 100);
  assert.ok(
    Math.abs(ev.staking_breakeven_years - expectedYrs) < 0.02,
    `Expected ~${expectedYrs.toFixed(2)} yrs, got ${ev.staking_breakeven_years}`
  );

  // Higher APY reduces breakeven years
  const evHigherApy = evaluateCompanyAtSolPrice(fwdi, solPrice, 8.0);
  assert.ok(evHigherApy.staking_breakeven_years < ev.staking_breakeven_years);

  // Profitable / exact breakeven returns 0
  const evProfit = evaluateCompanyAtSolPrice(fwdi, 250, apyPct);
  assert.equal(evProfit.staking_breakeven_years, 0);
  assert.equal(evProfit.rally_to_breakeven_pct, 0);
  assert.ok(evProfit.cushion_above_cost_pct > 0);

  // 0% APY while underwater returns null (never NaN or Infinity)
  const evZeroApy = evaluateCompanyAtSolPrice(fwdi, solPrice, 0);
  assert.equal(evZeroApy.staking_breakeven_years, null);
  assert.ok(Number.isFinite(evZeroApy.stress_score));

  // Company with effective_avg_cost_per_sol only (omitting effective_cost_basis_usd) still evaluates cleanly
  const avgOnly = evaluateCompanyAtSolPrice(
    { symbol: "SYN.US", holdings_sol: 1000, effective_avg_cost_per_sol: 150 },
    100,
    5.36
  );
  assert.equal(avgOnly.has_basis, true);
  assert.equal(avgOnly.cost_basis_usd, 150000);
  assert.equal(avgOnly.unrealized_pnl_usd, -50000);
});

test("5. Pure-Play mNAV calculation (FWDI, DFDV, UPXI, HSDT) & missing mCap fallback", () => {
  const spot = DATASET.market_stats.solana.spot_usd;
  const port = evaluatePortfolioAtSolPrice(DATASET, spot, 5.36);

  for (const sym of ["FWDI.US", "DFDV.US", "UPXI.US", "HSDT.US"]) {
    const c = port.active_evaluated.find((x) => x.symbol === sym);
    assert.ok(c, `Missing ${sym}`);
    const expectedMnav = c.market_cap_usd / (c.holdings_sol * spot);
    assert.ok(
      Math.abs(c.implied_mnav - expectedMnav) < 0.002,
      `${sym} mNAV mismatch: got ${c.implied_mnav}, expected ${expectedMnav}`
    );
    assert.ok(c.implied_mnav > 0.05 && c.implied_mnav < 1.0);
  }

  assert.ok(port.pure_play_aggregate_mnav > 0.45 && port.pure_play_aggregate_mnav < 0.55);

  const nonUs = port.active_evaluated.find((x) => x.symbol === "HODL.CN");
  assert.equal(nonUs.implied_mnav, null);
});

test("6. Deterministic stationary 5-day block bootstrap reproducibility, speed & monotonicity", () => {
  const rets = DATASET.market_stats.solana.daily_log_returns_365d;
  const targets = [109.41, 149.71, 184.21, 202.4, 232.63];

  const runA = runBootstrapRecovery(rets, 55.94, targets, {
    paths: 1500,
    horizonDays: 365,
    blockSize: 5,
    seed: 20261205,
  });
  const t0 = performance.now();
  const runB = runBootstrapRecovery(rets, 55.94, targets, {
    paths: 1500,
    horizonDays: 365,
    blockSize: 5,
    seed: 20261205,
  });
  const elapsedMs = performance.now() - t0;

  // Exact deterministic reproducibility & stationary block-bootstrap method
  assert.equal(runA.method, "stationary-block-bootstrap");
  assert.deepEqual(runA, runB);
  assert.ok(elapsedMs < 30, `Warm stationary bootstrap should be <30ms, took ${elapsedMs.toFixed(1)}ms`);
  assert.ok(runA.var95_30d_pct < 0);

  // Touch probability >= finish probability for every target
  for (const t of runA.targets) {
    assert.ok(t.prob_touch_365d >= t.prob_finish_365d);
    assert.ok(t.prob_touch_365d >= 0 && t.prob_touch_365d <= 1);
  }

  // Monotonicity: higher starting SOL price => higher (non-decreasing) recovery odds
  const lowP = runBootstrapRecovery(rets, 40, targets);
  const midP = runBootstrapRecovery(rets, 95, targets);
  const highP = runBootstrapRecovery(rets, 185, targets);
  const superP = runBootstrapRecovery(rets, 260, targets);

  for (let i = 0; i < targets.length; i++) {
    assert.ok(lowP.targets[i].prob_touch_365d <= midP.targets[i].prob_touch_365d);
    assert.ok(midP.targets[i].prob_touch_365d <= highP.targets[i].prob_touch_365d);
    assert.ok(highP.targets[i].prob_touch_365d <= superP.targets[i].prob_touch_365d);
    assert.ok(lowP.targets[i].prob_finish_365d <= midP.targets[i].prob_finish_365d);
    assert.ok(midP.targets[i].prob_finish_365d <= highP.targets[i].prob_finish_365d);
    // At $260, every target <= $232.63 is already touched at day 0 -> prob_touch_365d === 1
    assert.equal(superP.targets[i].prob_touch_365d, 1);
  }

  // Empty log-returns edge case
  const emptyBoot = runBootstrapRecovery([], 55.94, [100, 50]);
  assert.equal(emptyBoot.paths, 0);
  assert.equal(emptyBoot.method, "stationary-block-bootstrap");
  assert.equal(emptyBoot.targets[0].prob_touch_365d, 0);
  assert.equal(emptyBoot.targets[1].prob_touch_365d, 1);
});

test("7. Editorial generators & standalone 1200x630 Share Card SVG validity + XML escaping", () => {
  const noteSpot = generateWeeklyEditorialNote(DATASET, 55.94, 5.36);
  const notePeak = generateWeeklyEditorialNote(DATASET, 250, 5.36);
  const threadSpot = generateXThread(DATASET, 55.94, 5.36);

  assert.match(noteSpot, /22 of 22/);
  assert.match(noteSpot, /stationary 5-day block-bootstrap/);
  assert.match(noteSpot, /1\.22% median absolute error/);
  assert.match(notePeak, /0 of 22/);
  assert.match(threadSpot, /1\/6/);
  assert.match(threadSpot, /6\/6/);

  const svg = buildShareCardSvg(DATASET, 55.94, 5.36);
  assert.ok(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1200 630" width="1200" height="630"/);
  assert.ok(svg.trim().endsWith("</svg>"));
  assert.match(svg, /TREASURYWATCH SOL/);
  assert.match(svg, /Cross-Asset Corporate PnL/);
  assert.match(svg, /Rally needed:/);

  // Profitable scenario ($250) shows cushion instead of "Rally needed: 0.0%" and positive cross-asset axis tick
  const svgPeak = buildShareCardSvg(DATASET, 250, 5.36);
  assert.match(svgPeak, /Cushion:.*above avg/);
  assert.ok(!svgPeak.includes("Rally needed: 0.0%"), "Profitable Share Card must not display Rally needed: 0.0%");
  assert.match(svgPeak, /\+\d+%/);

  // Adversarial XML escaping test
  const maliciousDataset = structuredClone(DATASET);
  maliciousDataset.solana_companies[0].symbol = 'FWDI<script>&"';
  const escapedSvg = buildShareCardSvg(maliciousDataset, 55.94, 5.36);
  assert.ok(!escapedSvg.includes("<script>"), "Unescaped <script> tag found in SVG!");
  assert.ok(escapedSvg.includes("&lt;script&gt;&amp;&quot;"));
  assert.equal(escapeXml(`<tag attr="1">'&`), "&lt;tag attr=&quot;1&quot;&gt;&apos;&amp;");
});

test("8. server.mjs HTTP endpoints (/api/status, /api/dataset, /api/share-card.svg), HEAD & path-traversal defense", async () => {
  const server = createTreasuryServer({ offline: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Static root
    const homeRes = await fetch(`${base}/`);
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.headers.get("content-type"), /text\/html/);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /TreasuryWatch Sol/);

    // /api/status
    const stRes = await fetch(`${base}/api/status`);
    assert.equal(stRes.status, 200);
    const st = await stRes.json();
    assert.equal(st.ok, true);
    assert.equal(st.service, "treasurywatch-sol");
    assert.ok(!JSON.stringify(st).includes("CG-"));

    // /api/dataset
    const dsRes = await fetch(`${base}/api/dataset?offline=1`);
    assert.equal(dsRes.status, 200);
    const ds = await dsRes.json();
    assert.equal(ds.solana_companies.length, 24);

    // /api/share-card.svg?sol=120
    const svgRes = await fetch(`${base}/api/share-card.svg?sol=120&apy=5.36&offline=1`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get("content-type"), /image\/svg\+xml/);
    const svgBody = await svgRes.text();
    assert.match(svgBody, /viewBox="0 0 1200 630"/);
    assert.match(svgBody, /\$120/);

    // Empty ?apy= and ?sol= must fall back to defaults (never coerce "" -> 0 -> infinite breakeven)
    const emptyParamSvg = await (await fetch(`${base}/api/share-card.svg?sol=&apy=&offline=1`)).text();
    assert.match(emptyParamSvg, /At 5\.36% APY/);
    assert.ok(!emptyParamSvg.includes("At 0.00% APY"), "Empty apy= must not coerce to 0.00% APY");

    // HEAD requests must return 200 with empty body
    for (const headPath of ["/api/status", "/api/dataset?offline=1", "/api/share-card.svg?offline=1"]) {
      const hRes = await fetch(`${base}${headPath}`, { method: "HEAD" });
      assert.equal(hRes.status, 200);
      assert.equal((await hRes.text()).length, 0, `HEAD ${headPath} must return empty body`);
    }

    // Method rejection
    const postRes = await fetch(`${base}/api/status`, { method: "POST" });
    assert.equal(postRes.status, 405);

    // Path traversal & dotfile defenses
    const evilPaths = [
      "/../server.mjs",
      "/..%2fserver.mjs",
      "/%2e%2e/package.json",
      "/.env",
      "/data/../../package.json",
      "/%00index.html",
    ];
    for (const p of evilPaths) {
      const r = await fetch(`${base}${p}`);
      assert.ok(r.status === 403 || r.status === 404, `Expected 403/404 for ${p}, got ${r.status}`);
      assert.notEqual(r.status, 200, `Path traversal succeeded for ${p}!`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("9. Static security scan (0 .innerHTML, 0 eval, 0 secrets, localhost guard)", () => {
  const filesToScan = [
    path.join(ROOT, "server.mjs"),
    path.join(ROOT, "docs", "index.html"),
    path.join(ROOT, "docs", "app.js"),
    path.join(ROOT, "docs", "lib", "risk_engine.mjs"),
    path.join(ROOT, "docs", "lib", "charts_svg.mjs"),
  ];

  const forbiddenPatterns = [
    { name: ".innerHTML", re: /\.innerHTML\b/ },
    { name: ".outerHTML", re: /\.outerHTML\b/ },
    { name: "insertAdjacentHTML", re: /\binsertAdjacentHTML\b/ },
    { name: "eval()", re: /\beval\s*\(/ },
    { name: "new Function", re: /\bnew\s+Function\b/ },
    { name: "CoinGecko API key", re: /\bCG-[A-Za-z0-9]{16,}\b/ },
    { name: "GitHub PAT", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
    { name: "Private key header", re: /BEGIN [A-Z ]*PRIVATE KEY/ },
  ];

  for (const file of filesToScan) {
    const content = fs.readFileSync(file, "utf8");
    for (const rule of forbiddenPatterns) {
      assert.equal(
        rule.re.test(content),
        false,
        `Security violation (${rule.name}) found in ${path.relative(ROOT, file)}`
      );
    }
  }

  // Verify explicit localhost / 127.0.0.1 Mode 2 guard in docs/app.js
  const appJs = fs.readFileSync(path.join(ROOT, "docs", "app.js"), "utf8");
  assert.ok(
    appJs.includes('host === "localhost" || host === "127.0.0.1"'),
    'docs/app.js must guard Mode 2 probe with host === "localhost" || host === "127.0.0.1"'
  );
});

test("10. Headless Chrome E2E verification (Desktop 1440x900, Mobile 390x844, Embed, GitHub Pages subpath)", async () => {
  const result = await runChromeE2E({ saveScreenshots: process.env.SAVE_SCREENSHOTS === "1" });
  assert.equal(result.desktop.ledgerRows, 24);
  assert.equal(result.mobile.ledgerRows, 24);
  assert.equal(result.githubPagesSubpath.ledgerRows, 24);
});
