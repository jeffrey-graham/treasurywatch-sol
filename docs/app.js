/**
 * TreasuryWatch Sol — Main Observatory Application
 * Zero external dependencies. Strict DOM-API rendering using createElement & textContent only.
 * Instant-paint bundled snapshot + guarded Mode 2 localhost probe + live Solana Mainnet RPC verifier.
 */

import {
  DEFAULT_BOOTSTRAP_SEED,
  DEFAULT_STAKING_APY_PCT,
  buildShareCardSvg,
  clamp,
  computeAccumulationStats,
  computeValidationMetrics,
  evaluatePortfolioAtSolPrice,
  formatMnav,
  formatPct,
  formatSolCompact,
  formatUsdCompact,
  formatUsdPrice,
  formatYears,
  generateWeeklyEditorialNote,
  generateXThread,
  runBootstrapRecovery,
  safeNum,
} from "./lib/risk_engine.mjs";

import {
  renderAccumulationVsPriceSvg,
  renderBreakevenLadderSvg,
  renderMnavAndCrossAssetSvg,
} from "./lib/charts_svg.mjs";

const SOLANA_RPC_ENDPOINTS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];

const state = {
  dataset: null,
  liveSpotUsd: 55.94,
  solPriceUsd: 55.94,
  userAdjustedPrice: false,
  stakingApyPct: DEFAULT_STAKING_APY_PCT,
  liveEpoch: null,
  liveSlot: null,
  rpcVerified: false,
  accumWindowMode: "all",
  bootDemean: true,
  cohortFilter: "all",
  searchQuery: "",
  sortBy: "holdings_desc",
  selectedSymbol: null,
  embedMode: null,
  embedPreset: "ladder",
};

function byId(id) {
  return document.getElementById(id);
}

function makeEl(tag, className = "", text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function safeExternalUrl(url) {
  const s = String(url || "").trim();
  if (/^https?:\/\//i.test(s)) return s;
  return null;
}

function stressBadgeClass(tier) {
  if (tier === "Critical") return "tw-badge tw-badge-crimson";
  if (tier === "Severe") return "tw-badge tw-badge-amber";
  if (tier === "Elevated") return "tw-badge tw-badge-neutral";
  if (tier === "Resilient") return "tw-badge tw-badge-emerald";
  return "tw-badge tw-badge-neutral";
}

function copyTextSafe(text, fallbackTextarea = null) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopy(text, fallbackTextarea)
    );
  }
  return Promise.resolve(fallbackCopy(text, fallbackTextarea));
}

function fallbackCopy(text, fallbackTextarea) {
  if (fallbackTextarea) {
    fallbackTextarea.focus();
    fallbackTextarea.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
  const ta = makeEl("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

/**
 * Query live Solana Mainnet RPC (getEpochInfo + getInflationRate) with timeout & retry.
 */
async function rpcCallWithTimeout(endpoint, method, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(json.error.message || "RPC error");
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyLiveSolanaRpc() {
  const btn = byId("verify-rpc-btn");
  const statusEl = byId("rpc-status-text");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Querying Solana RPC…";
  }

  let epochInfo = null;
  let inflation = null;
  let usedEndpoint = null;

  for (const endpoint of SOLANA_RPC_ENDPOINTS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        [epochInfo, inflation] = await Promise.all([
          rpcCallWithTimeout(endpoint, "getEpochInfo", 7500),
          rpcCallWithTimeout(endpoint, "getInflationRate", 7500),
        ]);
        if (epochInfo && inflation) {
          usedEndpoint = endpoint;
          break;
        }
      } catch {
        // Retry once then fall through to backup endpoint
      }
    }
    if (usedEndpoint) break;
  }

  if (epochInfo && inflation) {
    const validatorInfl = safeNum(inflation.validator, 0.03527);
    const stakedRatio =
      safeNum(state.dataset?.mainnet_staking?.staked_ratio_pct, 65.77) / 100;
    const liveApyPct =
      stakedRatio > 0 ? Math.round((validatorInfl / stakedRatio) * 10000) / 100 : DEFAULT_STAKING_APY_PCT;

    state.stakingApyPct = liveApyPct;
    state.liveEpoch = epochInfo.epoch;
    state.liveSlot = epochInfo.absoluteSlot;
    state.rpcVerified = true;

    if (statusEl) {
      statusEl.textContent = `Live Verified · Epoch ${epochInfo.epoch} · ${liveApyPct.toFixed(2)}% APY`;
      statusEl.className = "tw-rpc-value tw-tabular tw-text-emerald";
    }
    if (btn) {
      btn.textContent = `Verified Epoch ${epochInfo.epoch}`;
      btn.disabled = false;
    }
    renderAll();
  } else {
    if (statusEl) {
      statusEl.textContent = `Snapshot Fallback · Epoch ${state.dataset?.mainnet_staking?.epoch ?? 1105} · ${state.stakingApyPct.toFixed(2)}% APY`;
    }
    if (btn) {
      btn.textContent = "Retry Live RPC Check";
      btn.disabled = false;
    }
  }
}

function getScenarioPrices() {
  const spot = state.liveSpotUsd;
  return {
    crash: Math.max(20, Math.round(spot * 0.6)),
    spot: Math.round(spot * 100) / 100,
    rebound: 120,
    avg: Math.round(safeNum(state.dataset?.solana_summary?.weighted_avg_entry_per_sol, 185)),
    peak: 250,
  };
}

function syncPriceControls(activeKey = null) {
  const slider = byId("sol-price-slider");
  if (slider) slider.value = String(Math.round(state.solPriceUsd));

  const prices = getScenarioPrices();
  document.querySelectorAll(".tw-scenario-pills .tw-pill").forEach((pill) => {
    const key = pill.getAttribute("data-scenario");
    const isMatch = activeKey
      ? key === activeKey
      : Math.abs(prices[key] - state.solPriceUsd) < 0.75;
    pill.classList.toggle("tw-pill-active", isMatch);
  });
}

function setScenarioPrice(newPrice, activeKey = null) {
  state.solPriceUsd = clamp(Math.round(safeNum(newPrice, state.liveSpotUsd) * 100) / 100, 20, 300);
  state.userAdjustedPrice = true;
  syncPriceControls(activeKey);
  renderAll();
}

function renderMastheadAndKpis(portfolio, bootSummary) {
  const spot = state.liveSpotUsd;
  const price = portfolio.sol_price_usd;
  const diffFromSpotPct = spot > 0 ? ((price / spot) - 1) * 100 : 0;
  const isSpot = Math.abs(price - spot) < 0.5;

  const isLiveRefreshed = Boolean(state.dataset?.live_refreshed_at_utc);
  const tsRaw = isLiveRefreshed ? state.dataset.live_refreshed_at_utc : state.dataset?.generated_at_utc;
  const tsFormatted = String(tsRaw || "").replace("T", " ").replace("Z", " UTC");
  const epoch = state.liveEpoch ?? state.dataset?.mainnet_staking?.epoch ?? 1105;
  const dateline = byId("dateline-meta");
  if (dateline) {
    dateline.textContent = `CoinGecko Analyst API & Solana Mainnet Epoch ${epoch} · ${isLiveRefreshed ? "Live Refreshed" : "Snapshot"} ${tsFormatted}`;
  }

  const headline = byId("hero-headline");
  if (headline) {
    const valStr = formatUsdCompact(portfolio.total_value_usd);
    const lossAbsStr = formatUsdCompact(Math.abs(portfolio.aggregate_pnl_usd));
    const pnlSignedStr = formatUsdCompact(portfolio.aggregate_pnl_usd, { signed: true });
    if (portfolio.underwater_count === portfolio.tracked_companies) {
      headline.textContent = `The ${valStr} Corporate Solana Stress Test: All ${portfolio.tracked_companies} Active Holders Underwater by ${lossAbsStr}`;
    } else if (portfolio.underwater_count === 0) {
      headline.textContent = `At ${formatUsdPrice(price)} SOL, All ${portfolio.tracked_companies} Corporate Treasuries Turn Profitable (${pnlSignedStr})`;
    } else {
      headline.textContent = `At ${formatUsdPrice(price)} SOL, ${portfolio.underwater_count} of ${portfolio.tracked_companies} Corporate Treasuries Remain Underwater (${pnlSignedStr})`;
    }
  }

  const deck = byId("hero-deck");
  if (deck) {
    deck.textContent = `Tracking ${formatSolCompact(portfolio.total_holdings_sol)} across ${portfolio.active_companies} active and ${portfolio.exited_companies} exited public companies (${portfolio.disclosed_count} official CoinGecko disclosures + ${portfolio.reconstructed_count} reconstructed from ${safeNum(state.dataset?.solana_summary?.total_transactions_harvested, 148)} SEC/wire filings). Pure-play US DATs trade at ${formatMnav(portfolio.pure_play_aggregate_mnav)} combined mNAV.`;
  }

  const priceEl = byId("slider-price-display");
  if (priceEl) priceEl.textContent = formatUsdPrice(price);

  const deltaEl = byId("slider-delta-badge");
  if (deltaEl) {
    if (isSpot) {
      deltaEl.textContent = "Live Spot";
      deltaEl.className = "tw-badge tw-badge-neutral tw-tabular";
    } else {
      deltaEl.textContent = `${formatPct(diffFromSpotPct)} vs Spot (${formatUsdPrice(spot)})`;
      deltaEl.className =
        diffFromSpotPct < 0
          ? "tw-badge tw-badge-crimson tw-tabular"
          : "tw-badge tw-badge-emerald tw-tabular";
    }
  }

  const rpcText = byId("rpc-status-text");
  if (rpcText && !state.rpcVerified) {
    const stakedPct = safeNum(state.dataset?.mainnet_staking?.staked_ratio_pct, 65.77);
    rpcText.textContent = `Epoch ${epoch} · ${state.stakingApyPct.toFixed(2)}% APY (${stakedPct.toFixed(1)}% staked)`;
  }

  // 4 KPI Cards
  const kpiVal = byId("kpi-value");
  const kpiValSub = byId("kpi-value-sub");
  if (kpiVal) kpiVal.textContent = formatUsdCompact(portfolio.total_value_usd);
  if (kpiValSub) {
    const circPct = safeNum(state.dataset?.mainnet_staking?.corporate_share_of_circulating_pct, 3.17);
    kpiValSub.textContent = `${formatSolCompact(portfolio.total_holdings_sol)} (${circPct.toFixed(2)}% circ.) · Cost ${formatUsdCompact(portfolio.total_cost_usd)}`;
  }

  const kpiPnl = byId("kpi-pnl");
  const kpiPnlSub = byId("kpi-pnl-sub");
  if (kpiPnl) {
    kpiPnl.textContent = formatUsdCompact(portfolio.aggregate_pnl_usd, { signed: true });
    kpiPnl.className = `tw-kpi-num tw-tabular ${portfolio.aggregate_pnl_usd < 0 ? "tw-text-crimson" : "tw-text-emerald"}`;
  }
  if (kpiPnlSub) {
    const rallyOrCushion =
      portfolio.aggregate_pnl_usd < 0
        ? `+${portfolio.aggregate_rally_to_breakeven_pct.toFixed(0)}% rally to ${formatUsdPrice(portfolio.weighted_avg_cost_per_sol)}`
        : `${portfolio.aggregate_cushion_above_cost_pct.toFixed(1)}% cushion above ${formatUsdPrice(portfolio.weighted_avg_cost_per_sol)}`;
    kpiPnlSub.textContent = `${formatPct(portfolio.aggregate_pnl_pct)} · ${portfolio.underwater_count}/${portfolio.tracked_companies} underwater · ${rallyOrCushion}`;
  }

  const kpiMnav = byId("kpi-mnav");
  const kpiMnavSub = byId("kpi-mnav-sub");
  if (kpiMnav) {
    kpiMnav.textContent = formatMnav(portfolio.pure_play_aggregate_mnav);
    const mnavColor =
      portfolio.pure_play_aggregate_mnav !== null && portfolio.pure_play_aggregate_mnav < 1.0
        ? "tw-text-amber"
        : "tw-text-emerald";
    kpiMnav.className = `tw-kpi-num tw-tabular ${mnavColor}`;
  }
  if (kpiMnavSub) {
    kpiMnavSub.textContent = `${formatUsdCompact(portfolio.pure_play_total_mcap_usd)} mCap / ${formatUsdCompact(portfolio.pure_play_total_value_usd)} SOL (${portfolio.pure_play_count} US DATs)`;
  }

  const kpiStaking = byId("kpi-staking");
  const kpiStakingSub = byId("kpi-staking-sub");
  const cohortTouchPct = bootSummary.cohortTarget?.prob_touch_365d_pct ?? 0;
  if (kpiStaking) {
    kpiStaking.textContent = formatYears(portfolio.aggregate_staking_breakeven_years);
    kpiStaking.className = `tw-kpi-num tw-tabular ${portfolio.aggregate_staking_breakeven_years === 0 ? "tw-text-emerald" : ""}`;
  }
  if (kpiStakingSub) {
    kpiStakingSub.textContent = `At ${state.stakingApyPct.toFixed(2)}% APY · 1Y touch odds: ${cohortTouchPct.toFixed(1)}% · 30d VaR ${formatPct(bootSummary.result.var95_30d_pct)}`;
  }
}

function renderInsights(portfolio) {
  const acc = computeAccumulationStats(state.dataset?.solana_companies);
  const waveTitle = byId("insight-wave-title");
  if (waveTitle) {
    waveTitle.textContent = `${Math.round(acc.pct_bought_at_or_above_150)}% of Corporate SOL Was Bought Above $150`;
  }
  const waveEl = byId("insight-wave-text");
  if (waveEl) {
    waveEl.textContent = `Across ${acc.total_txs} dated filings, ${acc.pct_bought_at_or_above_150.toFixed(1)}% of all gross corporate SOL (${formatSolCompact(acc.sol_bought_at_or_above_150)}) was purchased at $150/SOL or higher — with ${acc.peak_quarter_share_pct.toFixed(1)}% (${formatSolCompact(acc.peak_quarter_sol_bought)}) concentrated in ${acc.peak_quarter} alone.`;
  }

  const purePlays = portfolio.active_evaluated
    .filter((c) => c.cohort === "Pure-Play DAT" && c.implied_mnav !== null)
    .sort((a, b) => a.implied_mnav - b.implied_mnav);
  const minPp = purePlays[0];
  const maxPp = purePlays[purePlays.length - 1];
  const mnavTitle = byId("insight-mnav-title");
  if (mnavTitle && portfolio.pure_play_aggregate_mnav !== null) {
    const m = portfolio.pure_play_aggregate_mnav;
    if (m < 0.995) {
      mnavTitle.textContent = `Pure-Play DATs Price SOL at ${Math.round(m * 100)} Cents on the Dollar`;
    } else if (m > 1.005) {
      mnavTitle.textContent = `At ${formatUsdPrice(portfolio.sol_price_usd, 0)} SOL, Implied DAT mNAV Hits ${formatMnav(m)}`;
    } else {
      mnavTitle.textContent = `Pure-Play DATs Trade Near 1.00× NAV Parity`;
    }
  }
  const mnavEl = byId("insight-mnav-text");
  if (mnavEl && minPp && maxPp) {
    mnavEl.textContent = `The ${portfolio.pure_play_count} pure-play US SOL DATs hold ${formatUsdCompact(portfolio.pure_play_total_value_usd)} of SOL against ${formatUsdCompact(portfolio.pure_play_total_mcap_usd)} in equity market cap (${formatMnav(portfolio.pure_play_aggregate_mnav)} aggregate), ranging from ${formatMnav(minPp.implied_mnav)} (${minPp.symbol}) to ${formatMnav(maxPp.implied_mnav)} (${maxPp.symbol}).`;
  }

  const skya = portfolio.exited_evaluated.find((c) => c.symbol === "SKYA.US");
  const remix = portfolio.exited_evaluated.find((c) => c.symbol === "3825.T");
  const exitEl = byId("insight-exit-text");
  if (exitEl && skya && remix) {
    exitEl.textContent = `SkyAI (SKYA.US, ex-Sharps Tech) sold ${formatSolCompact(skya.exited_summary.total_sold_sol)} on ${skya.exited_summary.exit_date} at ~${formatUsdPrice(skya.exited_summary.avg_exit_price_usd)} (est. ${formatUsdCompact(skya.exited_summary.estimated_realized_pnl_usd, { signed: true })} loss, yet dodging the drop to ${formatUsdPrice(state.liveSpotUsd)}). Japan's Remixpoint (3825.T) booked the lone corporate gain: ${formatUsdCompact(remix.exited_summary.estimated_realized_pnl_usd, { signed: true })} (${formatPct(remix.exited_summary.estimated_realized_pnl_pct)}).`;
  }
}

function renderBootstrapSection(portfolio) {
  const rets = state.dataset?.market_stats?.solana?.daily_log_returns_365d || [];
  const ladder = portfolio.breakeven_ladder;
  const lowest = ladder[0];
  const highest = ladder[ladder.length - 1];
  const upxi = portfolio.active_evaluated.find((c) => c.symbol === "UPXI.US");
  const fwdi = portfolio.active_evaluated.find((c) => c.symbol === "FWDI.US");

  const benchmarks = [
    { label: `Lowest Cost Holder (${lowest?.symbol || "BTGO.US"})`, price: lowest?.avg_cost_per_sol || 109.41 },
    { label: `Mid-Tier Pure-Play (${upxi?.symbol || "UPXI.US"})`, price: upxi?.avg_cost_per_sol || 149.71 },
    { label: `Corporate Weighted Average (${portfolio.tracked_companies} firms)`, price: portfolio.weighted_avg_cost_per_sol, isCohort: true },
    { label: `Largest Holder (${fwdi?.symbol || "FWDI.US"}, ${formatSolCompact(fwdi?.holdings_sol ?? 8727694)})`, price: fwdi?.avg_cost_per_sol || 202.4 },
    { label: `Highest Cost Holder (${highest?.symbol || "DEVS"})`, price: highest?.avg_cost_per_sol || 232.63 },
  ];

  const boot = runBootstrapRecovery(
    rets,
    portfolio.sol_price_usd,
    benchmarks.map((b) => b.price),
    {
      paths: 1500,
      horizonDays: 365,
      blockSize: 5,
      seed: DEFAULT_BOOTSTRAP_SEED,
      demean: state.bootDemean,
    }
  );

  const captionEl = byId("bootstrap-caption");
  if (captionEl) {
    captionEl.textContent = state.bootDemean
      ? `1,500 deterministic paths from a stationary 5-day block-bootstrap (geometric block length, mean 5d) on CoinGecko's 365-day SOL daily log-returns (${boot.empirical_annualized_vol_pct.toFixed(1)}% annualized vol, drift-neutral so trailing ${boot.empirical_annualized_drift_pct.toFixed(0)}%/yr bear drift is not linearly extrapolated forever).`
      : `1,500 deterministic paths from a stationary 5-day block-bootstrap WITH raw trailing-1Y bear drift (${boot.empirical_annualized_drift_pct.toFixed(1)}%/yr drift, ${boot.empirical_annualized_vol_pct.toFixed(1)}% annualized vol) — severe bear-regime persistence stress test.`;
  }

  const summaryHost = byId("bootstrap-summary-bar");
  if (summaryHost) {
    const cards = [
      { label: "30-Day 95% Drawdown VaR", value: formatPct(boot.var95_30d_pct), cls: "tw-text-crimson" },
      { label: "Realized 365d Volatility", value: `${boot.empirical_annualized_vol_pct.toFixed(1)}% ann.`, cls: "" },
      { label: "Simulated 1Y Median SOL", value: formatUsdPrice(boot.median_365d_price_usd), cls: "" },
      { label: "1Y 10th – 90th Percentile", value: `${formatUsdPrice(boot.p10_365d_price_usd, 0)} – ${formatUsdPrice(boot.p90_365d_price_usd, 0)}`, cls: "" },
    ];
    summaryHost.replaceChildren(
      ...cards.map((c) => {
        const box = makeEl("div", "tw-boot-stat");
        box.appendChild(makeEl("div", "tw-boot-stat-label", c.label));
        box.appendChild(makeEl("div", `tw-boot-stat-val tw-tabular ${c.cls}`, c.value));
        return box;
      })
    );
  }

  const tbody = byId("bootstrap-table-body");
  const apy = state.stakingApyPct / 100;
  if (tbody) {
    const rows = benchmarks.map((b, idx) => {
      const t = boot.targets[idx];
      const rallyNeeded =
        portfolio.sol_price_usd < b.price ? (b.price / portfolio.sol_price_usd - 1) * 100 : 0;
      const stakingYrs =
        portfolio.sol_price_usd >= b.price
          ? 0
          : apy > 0
            ? Math.log(b.price / portfolio.sol_price_usd) / Math.log(1 + apy)
            : null;

      const tr = makeEl("tr", b.isCohort ? "tw-ledger-row-selected" : "");
      tr.appendChild(makeEl("td", b.isCohort ? "tw-co-name" : "", b.label));
      tr.appendChild(makeEl("td", "tw-num", formatUsdPrice(b.price)));
      tr.appendChild(
        makeEl(
          "td",
          `tw-num ${rallyNeeded > 0 ? "tw-text-crimson" : "tw-text-emerald"}`,
          rallyNeeded > 0 ? formatPct(rallyNeeded, { signed: true }) : "Already Above"
        )
      );
      tr.appendChild(
        makeEl(
          "td",
          `tw-num ${t.prob_touch_365d_pct >= 50 ? "tw-text-emerald" : t.prob_touch_365d_pct < 10 ? "tw-text-crimson" : "tw-text-amber"}`,
          `${t.prob_touch_365d_pct.toFixed(1)}%`
        )
      );
      tr.appendChild(makeEl("td", "tw-num", `${t.prob_finish_365d_pct.toFixed(1)}%`));
      tr.appendChild(makeEl("td", "tw-num", formatYears(stakingYrs)));
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  return {
    result: boot,
    cohortTarget: boot.targets[2] || { prob_touch_365d_pct: 0, prob_finish_365d_pct: 0 },
  };
}

function renderLedger(portfolio) {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = portfolio.companies.filter((c) => {
    if (state.cohortFilter === "Pure-Play DAT" && c.cohort !== "Pure-Play DAT") return false;
    if (state.cohortFilter === "Operating Crypto Firm" && c.cohort !== "Operating Crypto Firm") return false;
    if (state.cohortFilter === "Exited (0 SOL)" && !c.is_exited) return false;
    if (state.cohortFilter === "disclosed" && c.basis_mode !== "disclosed") return false;
    if (state.cohortFilter === "reconstructed" && c.basis_mode !== "reconstructed") return false;

    if (q) {
      const hay = `${c.symbol} ${c.name} ${c.country} ${c.cohort}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (state.sortBy === "holdings_desc") return safeNum(b.holdings_sol, 0) - safeNum(a.holdings_sol, 0);
    if (state.sortBy === "stress_desc") return safeNum(b.stress_score, -1) - safeNum(a.stress_score, -1);
    if (state.sortBy === "avg_cost_desc") return safeNum(b.avg_cost_per_sol, -1) - safeNum(a.avg_cost_per_sol, -1);
    if (state.sortBy === "avg_cost_asc") {
      const aa = a.avg_cost_per_sol > 0 ? a.avg_cost_per_sol : 1e9;
      const bb = b.avg_cost_per_sol > 0 ? b.avg_cost_per_sol : 1e9;
      return aa - bb;
    }
    if (state.sortBy === "mnav_asc") {
      const ma = a.implied_mnav !== null ? a.implied_mnav : 1e9;
      const mb = b.implied_mnav !== null ? b.implied_mnav : 1e9;
      return ma - mb;
    }
    if (state.sortBy === "pnl_asc") {
      const pa = a.unrealized_pnl_pct !== null ? a.unrealized_pnl_pct : 1e9;
      const pb = b.unrealized_pnl_pct !== null ? b.unrealized_pnl_pct : 1e9;
      return pa - pb;
    }
    return 0;
  });

  const badge = byId("ledger-count-badge");
  if (badge) badge.textContent = `${filtered.length} of ${portfolio.total_companies} shown`;

  const tbody = byId("ledger-table-body");
  if (!tbody) return;

  if (filtered.length === 0) {
    const tr = makeEl("tr");
    const td = makeEl("td", "tw-text-muted", "No companies match the current cohort filter and search query.");
    td.colSpan = 10;
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }

  const rows = filtered.map((c) => {
    const isSelected = state.selectedSymbol === c.symbol;
    const tr = makeEl("tr", `tw-ledger-row${isSelected ? " tw-ledger-row-selected" : ""}`);
    tr.addEventListener("click", () => selectCompanyForInspection(c.symbol));

    // Col 1: Name / Ticker
    const tdName = makeEl("td");
    tdName.appendChild(makeEl("span", "tw-co-name", c.name));
    tdName.appendChild(makeEl("span", "tw-co-meta tw-mono", `${c.symbol} · ${c.country || "—"}`));
    tr.appendChild(tdName);

    // Col 2: Cohort & Basis
    const tdCohort = makeEl("td");
    tdCohort.appendChild(makeEl("span", "tw-tag", c.cohort));
    const basisCls =
      c.basis_mode === "disclosed"
        ? "tw-tag tw-tag-disclosed"
        : c.basis_mode === "reconstructed"
          ? "tw-tag tw-tag-reconstructed"
          : "tw-tag tw-tag-exited";
    const basisLbl =
      c.basis_mode === "disclosed"
        ? "Disclosed"
        : c.basis_mode === "reconstructed"
          ? "Reconstructed"
          : "Exited";
    tdCohort.appendChild(makeEl("span", basisCls, basisLbl));
    tr.appendChild(tdCohort);

    // Col 3: Holdings
    tr.appendChild(
      makeEl("td", "tw-num", c.is_exited ? "0 SOL" : formatSolCompact(c.holdings_sol))
    );

    // Col 4: Avg Cost
    tr.appendChild(
      makeEl("td", "tw-num", c.has_basis ? formatUsdPrice(c.avg_cost_per_sol) : "—")
    );

    // Col 5: Treasury Value
    tr.appendChild(
      makeEl("td", "tw-num", c.is_exited ? "$0" : formatUsdCompact(c.value_at_price_usd))
    );

    // Col 6: Unrealized PnL
    const tdPnl = makeEl("td", "tw-num");
    if (c.is_exited && c.exited_summary) {
      const ep = c.exited_summary.estimated_realized_pnl_usd;
      tdPnl.textContent = ep !== null ? `Realized ${formatUsdCompact(ep, { signed: true })}` : "Exited";
      tdPnl.classList.add(ep !== null && ep >= 0 ? "tw-text-emerald" : "tw-text-muted");
    } else if (c.unrealized_pnl_usd !== null) {
      const cls = c.unrealized_pnl_usd < 0 ? "tw-text-crimson" : "tw-text-emerald";
      tdPnl.classList.add(cls);
      tdPnl.textContent = `${formatUsdCompact(c.unrealized_pnl_usd, { signed: true })} (${formatPct(c.unrealized_pnl_pct)})`;
    } else {
      tdPnl.textContent = "—";
    }
    tr.appendChild(tdPnl);

    // Col 7: Implied mNAV
    const tdMnav = makeEl("td", "tw-num");
    if (c.implied_mnav !== null) {
      tdMnav.textContent = formatMnav(c.implied_mnav);
      if (c.cohort === "Pure-Play DAT" && c.implied_mnav < 1.0) {
        tdMnav.classList.add(c.implied_mnav < 0.35 ? "tw-text-crimson" : "tw-text-amber");
      }
    } else {
      tdMnav.textContent = "—";
      tdMnav.classList.add("tw-text-muted");
    }
    tr.appendChild(tdMnav);

    // Col 8: Staking Breakeven
    tr.appendChild(
      makeEl("td", "tw-num", c.is_exited ? "—" : formatYears(c.staking_breakeven_years))
    );

    // Col 9: Stress Score
    const tdStress = makeEl("td", "tw-num");
    if (c.stress_score !== null) {
      tdStress.appendChild(
        makeEl("span", stressBadgeClass(c.stress_tier), `${c.stress_score.toFixed(0)} · ${c.stress_tier}`)
      );
    } else {
      tdStress.appendChild(makeEl("span", "tw-badge tw-badge-neutral", "Exited"));
    }
    tr.appendChild(tdStress);

    // Col 10: Filings trigger button
    const tdAct = makeEl("td");
    const btn = makeEl(
      "button",
      "tw-btn tw-btn-ghost",
      isSelected ? `Hide (${c.tx_count})` : `Inspect (${c.tx_count})`
    );
    btn.type = "button";
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      selectCompanyForInspection(isSelected ? null : c.symbol);
    });
    tdAct.appendChild(btn);
    tr.appendChild(tdAct);

    return tr;
  });

  tbody.replaceChildren(...rows);

  if (state.selectedSymbol) {
    const selectedObj = portfolio.companies.find((c) => c.symbol === state.selectedSymbol);
    renderProvenanceInspector(selectedObj || null);
  } else {
    renderProvenanceInspector(null);
  }
}

function renderLedgerOnly() {
  if (!state.dataset) return;
  const portfolio = evaluatePortfolioAtSolPrice(state.dataset, state.solPriceUsd, state.stakingApyPct);
  renderLedger(portfolio);
}

function selectCompanyForInspection(symbol, scrollIntoView = false) {
  state.selectedSymbol = symbol;
  if (!state.dataset) return;
  const portfolio = evaluatePortfolioAtSolPrice(state.dataset, state.solPriceUsd, state.stakingApyPct);
  renderLedger(portfolio);
  if (scrollIntoView && symbol) {
    const insp = byId("provenance-inspector");
    if (insp && !insp.hidden) insp.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function renderProvenanceInspector(company) {
  const host = byId("provenance-inspector");
  if (!host) return;
  if (!company) {
    host.hidden = true;
    return;
  }
  host.hidden = false;

  const title = byId("inspector-title");
  const meta = byId("inspector-meta");
  if (title) title.textContent = `${company.name} (${company.symbol})`;
  if (meta) {
    meta.textContent = company.is_exited
      ? `${company.country || "Global"} · Fully Exited (0 SOL remaining) · ${company.tx_count} chronological filings archived`
      : `${company.country || "Global"} · ${company.cohort} · Basis: ${company.basis_mode} · ${company.tx_count} dated filings (${company.first_buy_date || "—"} to ${company.last_tx_date || "—"})`;
  }

  const cardsHost = byId("inspector-stress-grid");
  if (cardsHost) {
    let cards;
    if (company.is_exited && company.exited_summary) {
      const ex = company.exited_summary;
      cards = [
        { label: "Total Bought", value: `${formatSolCompact(ex.total_bought_sol)} (${formatUsdCompact(ex.total_bought_usd)})` },
        { label: "Avg Entry → Exit", value: `${formatUsdPrice(ex.avg_entry_price_usd)} → ${formatUsdPrice(ex.avg_exit_price_usd)}` },
        { label: "Implied Exit Proceeds", value: formatUsdCompact(ex.implied_exit_value_usd) },
        {
          label: "Est. Realized PnL",
          value: `${formatUsdCompact(ex.estimated_realized_pnl_usd, { signed: true })} (${formatPct(ex.estimated_realized_pnl_pct)})`,
        },
      ];
    } else {
      const sc = company.stress_components || { underwater_pts: 0, mnav_concentration_pts: 0, horizon_pts: 0 };
      cards = [
        { label: "Composite Stress Score", value: `${safeNum(company.stress_score, 0).toFixed(1)} / 100 (${company.stress_tier})` },
        { label: "Pillar 1 · Underwater Depth", value: `${sc.underwater_pts.toFixed(1)} / 40 pts` },
        { label: "Pillar 2 · mNAV & Concentration", value: `${sc.mnav_concentration_pts.toFixed(1)} / 30 pts` },
        { label: "Pillar 3 · Rally & Staking Horizon", value: `${sc.horizon_pts.toFixed(1)} / 30 pts` },
      ];
    }
    cardsHost.replaceChildren(
      ...cards.map((item) => {
        const box = makeEl("div", "tw-boot-stat");
        box.appendChild(makeEl("div", "tw-boot-stat-label", item.label));
        box.appendChild(makeEl("div", "tw-boot-stat-val tw-tabular", item.value));
        return box;
      })
    );
  }

  const txBody = byId("inspector-tx-body");
  if (txBody) {
    const txs = Array.isArray(company.transactions) ? company.transactions : [];
    if (txs.length === 0) {
      const tr = makeEl("tr");
      const td = makeEl("td", "tw-text-muted", "No individual transaction records archived for this entity.");
      td.colSpan = 8;
      tr.appendChild(td);
      txBody.replaceChildren(tr);
    } else {
      const rows = txs.map((tx) => {
        const tr = makeEl("tr");
        const isBuy = safeNum(tx.holding_net_change, 0) >= 0;
        tr.appendChild(makeEl("td", "tw-mono", tx.date_iso || "—"));
        tr.appendChild(
          makeEl("td", isBuy ? "tw-text-emerald" : "tw-text-crimson", isBuy ? "BUY" : "SELL")
        );
        tr.appendChild(
          makeEl(
            "td",
            `tw-num ${isBuy ? "tw-text-emerald" : "tw-text-crimson"}`,
            `${isBuy ? "+" : ""}${formatSolCompact(tx.holding_net_change)}`
          )
        );
        tr.appendChild(makeEl("td", "tw-num", formatSolCompact(tx.holding_balance)));
        tr.appendChild(makeEl("td", "tw-num", formatUsdPrice(tx.implied_unit_price_usd)));
        tr.appendChild(makeEl("td", "tw-num", formatUsdCompact(tx.implied_value_usd)));
        tr.appendChild(
          makeEl(
            "td",
            "tw-text-muted",
            tx.price_source === "disclosed" ? "Filing Disclosed" : "CoinGecko Daily Close"
          )
        );

        const tdUrl = makeEl("td");
        const cleanUrl = safeExternalUrl(tx.source_url);
        if (cleanUrl) {
          const a = makeEl("a", "tw-filing-link", "View Filing ↗");
          a.href = cleanUrl;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          tdUrl.appendChild(a);
        } else {
          tdUrl.appendChild(makeEl("span", "tw-text-muted", "—"));
        }
        tr.appendChild(tdUrl);
        return tr;
      });
      txBody.replaceChildren(...rows);
    }
  }
}

function renderValidationTable() {
  const val = computeValidationMetrics(state.dataset?.solana_companies);
  const badge = byId("validation-median-badge");
  if (badge) {
    badge.textContent = `${val.median_abs_error_pct.toFixed(2)}% Median Error · ${val.value_weighted_abs_error_pct.toFixed(2)}% Value-Wtd`;
  }

  const tbody = byId("validation-table-body");
  if (!tbody) return;

  const rows = val.rows.map((r) => {
    const tr = makeEl("tr");
    const tdName = makeEl("td");
    tdName.appendChild(makeEl("span", "tw-co-name", r.name));
    tdName.appendChild(makeEl("span", "tw-co-meta tw-mono", r.symbol));
    tr.appendChild(tdName);

    tr.appendChild(makeEl("td", "tw-num", String(r.tx_count)));
    tr.appendChild(makeEl("td", "tw-num", formatUsdCompact(r.disclosed_entry_value_usd)));
    tr.appendChild(makeEl("td", "tw-num", formatUsdCompact(r.reconstructed_entry_value_usd)));
    tr.appendChild(makeEl("td", "tw-num", formatUsdCompact(r.diff_usd, { signed: true })));

    const errCls = r.abs_error_pct <= 3.5 ? "tw-text-emerald" : r.abs_error_pct <= 10 ? "tw-text-amber" : "tw-text-crimson";
    tr.appendChild(makeEl("td", `tw-num ${errCls}`, `${r.abs_error_pct.toFixed(2)}%`));
    return tr;
  });

  tbody.replaceChildren(...rows);
}

function getEmbedIframeHtml(preset) {
  const cleanOriginPath = `${window.location.origin}${window.location.pathname}`;
  const priceParam =
    Math.abs(state.solPriceUsd - state.liveSpotUsd) >= 0.5
      ? `&sol=${Math.round(state.solPriceUsd)}`
      : "";
  const src = `${cleanOriginPath}?embed=${encodeURIComponent(preset)}${priceParam}`;
  const height = preset === "card" ? 290 : preset === "mnav" ? 460 : 700;
  return `<iframe src="${src}" width="100%" height="${height}" style="border:1px solid #E5E0D8;border-radius:5px;background:#FAF8F5;" loading="lazy" title="TreasuryWatch Sol Live Widget"></iframe>`;
}

function updateShareModalContent() {
  if (!state.dataset) return;
  const svgStr = buildShareCardSvg(state.dataset, state.solPriceUsd, state.stakingApyPct);
  const preview = byId("share-card-preview");
  if (preview) {
    preview.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgStr)}`;
  }

  const embedBox = byId("embed-code-box");
  if (embedBox) {
    embedBox.value = getEmbedIframeHtml(state.embedPreset);
  }

  const noteBox = byId("substack-note-box");
  if (noteBox) {
    noteBox.value = generateWeeklyEditorialNote(state.dataset, state.solPriceUsd, state.stakingApyPct);
  }

  const threadBox = byId("x-thread-box");
  if (threadBox) {
    threadBox.value = generateXThread(state.dataset, state.solPriceUsd, state.stakingApyPct);
  }
}

function openShareModal(preset = null) {
  if (preset) {
    state.embedPreset = preset;
    const sel = byId("embed-widget-select");
    if (sel) sel.value = preset;
  }
  updateShareModalContent();
  const feedback = byId("share-feedback");
  if (feedback) feedback.textContent = "";
  const backdrop = byId("share-modal-backdrop");
  if (backdrop) backdrop.hidden = false;
}

function closeShareModal() {
  const backdrop = byId("share-modal-backdrop");
  if (backdrop) backdrop.hidden = true;
}

function downloadShareCardSvg() {
  if (!state.dataset) return;
  const svgStr = buildShareCardSvg(state.dataset, state.solPriceUsd, state.stakingApyPct);
  const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = makeEl("a");
  a.href = url;
  a.download = `treasurywatch-sol-${Math.round(state.solPriceUsd)}usd.svg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const fb = byId("share-feedback");
  if (fb) fb.textContent = `Downloaded 1200×630 editorial card (treasurywatch-sol-${Math.round(state.solPriceUsd)}usd.svg).`;
}

/**
 * Render Compact Borderless Embeddable Writer Widget (?embed=card | ?embed=ladder | ?embed=mnav)
 */
function renderEmbedMode() {
  const root = byId("embed-root");
  const shell = byId("app-shell");
  if (!root || !state.dataset) return;
  document.body.classList.add("tw-embed-mode");
  if (shell) shell.hidden = true;
  root.hidden = false;

  const portfolio = evaluatePortfolioAtSolPrice(state.dataset, state.solPriceUsd, state.stakingApyPct);
  const frame = makeEl("section", "tw-embed-frame");

  // Header
  const header = makeEl("div", "tw-embed-header");
  const titleWrap = makeEl("div");
  titleWrap.appendChild(makeEl("span", "tw-section-label", "TREASURYWATCH SOL · LIVE EMBED"));
  const titleText =
    state.embedMode === "card"
      ? `Corporate SOL Stress Test at ${formatUsdPrice(portfolio.sol_price_usd)}`
      : state.embedMode === "mnav"
        ? `Pure-Play DAT mNAV & Cross-Asset Drawdown (${formatUsdPrice(portfolio.sol_price_usd)} SOL)`
        : `Corporate SOL Breakeven Ladder (${portfolio.underwater_count}/${portfolio.tracked_companies} Underwater at ${formatUsdPrice(portfolio.sol_price_usd)})`;
  titleWrap.appendChild(makeEl("h1", "tw-embed-title", titleText));
  header.appendChild(titleWrap);

  const badge = makeEl(
    "span",
    portfolio.aggregate_pnl_usd < 0 ? "tw-badge tw-badge-crimson tw-tabular" : "tw-badge tw-badge-emerald tw-tabular",
    `Agg PnL: ${formatUsdCompact(portfolio.aggregate_pnl_usd, { signed: true })} (${formatPct(portfolio.aggregate_pnl_pct)})`
  );
  header.appendChild(badge);
  frame.appendChild(header);

  // Compact scenario pills inside embed
  const prices = getScenarioPrices();
  const pillsWrap = makeEl("div", "tw-scenario-pills");
  const scenarios = [
    { key: "crash", label: "-40% Crash" },
    { key: "spot", label: `Live ${formatUsdPrice(state.liveSpotUsd, 0)}` },
    { key: "rebound", label: "$120" },
    { key: "avg", label: `${formatUsdPrice(prices.avg, 0)} Avg` },
    { key: "peak", label: "$250" },
  ];
  for (const s of scenarios) {
    const pBtn = makeEl("button", "tw-pill tw-pill-sm", s.label);
    pBtn.type = "button";
    if (Math.abs(prices[s.key] - state.solPriceUsd) < 0.75) pBtn.classList.add("tw-pill-active");
    pBtn.addEventListener("click", () => {
      state.solPriceUsd = prices[s.key];
      state.userAdjustedPrice = true;
      renderEmbedMode();
    });
    pillsWrap.appendChild(pBtn);
  }
  frame.appendChild(pillsWrap);

  // Widget Body
  const circShare = safeNum(state.dataset?.mainnet_staking?.corporate_share_of_circulating_pct, 3.17);
  if (state.embedMode === "card") {
    const grid = makeEl("div", "tw-kpi-grid");
    const items = [
      { label: "CORPORATE SOL VALUE", val: formatUsdCompact(portfolio.total_value_usd), sub: `${formatSolCompact(portfolio.total_holdings_sol)} held`, cls: "" },
      { label: "UNREALIZED PNL", val: formatUsdCompact(portfolio.aggregate_pnl_usd, { signed: true }), sub: `${formatPct(portfolio.aggregate_pnl_pct)} · ${portfolio.underwater_count}/${portfolio.tracked_companies} underwater`, cls: portfolio.aggregate_pnl_usd < 0 ? "tw-text-crimson" : "tw-text-emerald" },
      { label: "PURE-PLAY DAT mNAV", val: formatMnav(portfolio.pure_play_aggregate_mnav), sub: `${formatUsdCompact(portfolio.pure_play_total_mcap_usd)} mCap / ${formatUsdCompact(portfolio.pure_play_total_value_usd)} SOL`, cls: "tw-text-amber" },
      { label: "STAKING BREAKEVEN", val: formatYears(portfolio.aggregate_staking_breakeven_years), sub: `At ${state.stakingApyPct.toFixed(2)}% live native APY`, cls: "" },
    ];
    for (const it of items) {
      const card = makeEl("div", "tw-card tw-kpi-card");
      card.appendChild(makeEl("div", "tw-kpi-label", it.label));
      card.appendChild(makeEl("div", `tw-kpi-num tw-tabular ${it.cls}`, it.val));
      card.appendChild(makeEl("div", "tw-kpi-sub", it.sub));
      grid.appendChild(card);
    }
    frame.appendChild(grid);
  } else if (state.embedMode === "mnav") {
    const host = makeEl("div", "tw-chart-host");
    renderMnavAndCrossAssetSvg(host, portfolio.companies, state.dataset.cross_asset_benchmarks, {
      corporateSharePct: circShare,
    });
    frame.appendChild(host);
  } else {
    const host = makeEl("div", "tw-chart-host");
    renderBreakevenLadderSvg(host, portfolio.active_evaluated, portfolio.sol_price_usd, {
      compact: true,
      weightedAvgCost: portfolio.weighted_avg_cost_per_sol,
      onPriceDrag: (dragPrice) => {
        state.solPriceUsd = dragPrice;
        state.userAdjustedPrice = true;
        renderEmbedMode();
      },
    });
    frame.appendChild(host);
  }

  // Attribution Footer
  const footer = makeEl("div", "tw-embed-footer");
  footer.appendChild(makeEl("span", "", "Powered by TreasuryWatch Sol · CoinGecko Data"));
  const fullLink = makeEl("a", "", "Open Full Observatory ↗");
  fullLink.href = `${window.location.origin}${window.location.pathname}`;
  fullLink.target = "_blank";
  fullLink.rel = "noopener noreferrer";
  footer.appendChild(fullLink);
  frame.appendChild(footer);

  root.replaceChildren(frame);
}

/**
 * Full Observatory Render Pipeline
 */
function renderAll() {
  if (!state.dataset) return;
  if (state.embedMode) {
    renderEmbedMode();
    return;
  }

  const portfolio = evaluatePortfolioAtSolPrice(state.dataset, state.solPriceUsd, state.stakingApyPct);
  const bootSummary = renderBootstrapSection(portfolio);
  const circShare = safeNum(state.dataset?.mainnet_staking?.corporate_share_of_circulating_pct, 3.17);
  renderMastheadAndKpis(portfolio, bootSummary);
  renderInsights(portfolio);

  renderBreakevenLadderSvg(
    byId("chart-ladder"),
    portfolio.active_evaluated,
    portfolio.sol_price_usd,
    {
      weightedAvgCost: portfolio.weighted_avg_cost_per_sol,
      onPriceDrag: (dragPrice) => setScenarioPrice(dragPrice),
      onSelectCompany: (sym) => selectCompanyForInspection(sym, true),
    }
  );

  renderAccumulationVsPriceSvg(
    byId("chart-accumulation"),
    state.dataset?.market_stats?.solana?.daily_series_180d,
    state.dataset?.solana_companies,
    {
      dailyLogReturns: state.dataset?.market_stats?.solana?.daily_log_returns_365d,
      solPriceUsd: portfolio.sol_price_usd,
      weightedAvgCost: portfolio.weighted_avg_cost_per_sol,
      windowMode: state.accumWindowMode,
    }
  );

  renderMnavAndCrossAssetSvg(
    byId("chart-mnav"),
    portfolio.companies,
    state.dataset?.cross_asset_benchmarks,
    { corporateSharePct: circShare }
  );

  renderLedger(portfolio);
  renderValidationTable();

  const modalBackdrop = byId("share-modal-backdrop");
  if (modalBackdrop && !modalBackdrop.hidden) {
    updateShareModalContent();
  }
}

function wireEvents() {
  const slider = byId("sol-price-slider");
  if (slider) {
    slider.addEventListener("input", () => {
      setScenarioPrice(Number(slider.value));
    });
  }

  document.querySelectorAll(".tw-scenario-pills .tw-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const key = pill.getAttribute("data-scenario");
      const prices = getScenarioPrices();
      if (prices[key] !== undefined) {
        setScenarioPrice(prices[key], key);
      }
    });
  });

  const rpcBtn = byId("verify-rpc-btn");
  if (rpcBtn) rpcBtn.addEventListener("click", verifyLiveSolanaRpc);

  const accumAll = byId("accum-mode-all");
  const accum180 = byId("accum-mode-180d");
  if (accumAll && accum180) {
    accumAll.addEventListener("click", () => {
      state.accumWindowMode = "all";
      accumAll.classList.add("tw-pill-active");
      accum180.classList.remove("tw-pill-active");
      renderAll();
    });
    accum180.addEventListener("click", () => {
      state.accumWindowMode = "180d";
      accum180.classList.add("tw-pill-active");
      accumAll.classList.remove("tw-pill-active");
      renderAll();
    });
  }

  const bootNeutral = byId("boot-mode-neutral");
  const bootRaw = byId("boot-mode-raw");
  if (bootNeutral && bootRaw) {
    bootNeutral.addEventListener("click", () => {
      state.bootDemean = true;
      bootNeutral.classList.add("tw-pill-active");
      bootRaw.classList.remove("tw-pill-active");
      renderAll();
    });
    bootRaw.addEventListener("click", () => {
      state.bootDemean = false;
      bootRaw.classList.add("tw-pill-active");
      bootNeutral.classList.remove("tw-pill-active");
      renderAll();
    });
  }

  document.querySelectorAll(".tw-filter-pills .tw-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.cohortFilter = pill.getAttribute("data-cohort") || "all";
      document.querySelectorAll(".tw-filter-pills .tw-pill").forEach((p) => {
        p.classList.toggle("tw-pill-active", p === pill);
      });
      renderLedgerOnly();
    });
  });

  const search = byId("company-search");
  if (search) {
    search.addEventListener("input", () => {
      state.searchQuery = search.value;
      renderLedgerOnly();
    });
  }

  const sortSel = byId("company-sort");
  if (sortSel) {
    sortSel.addEventListener("change", () => {
      state.sortBy = sortSel.value;
      renderLedgerOnly();
    });
  }

  const closeInsp = byId("close-inspector-btn");
  if (closeInsp) {
    closeInsp.addEventListener("click", () => selectCompanyForInspection(null));
  }

  const openShareBtn = byId("open-share-btn");
  if (openShareBtn) openShareBtn.addEventListener("click", () => openShareModal());

  document.querySelectorAll(".tw-embed-shortcut").forEach((btn) => {
    btn.addEventListener("click", () => {
      openShareModal(btn.getAttribute("data-embed-preset") || "ladder");
    });
  });

  const closeShareBtn = byId("close-share-btn");
  if (closeShareBtn) closeShareBtn.addEventListener("click", closeShareModal);

  const backdrop = byId("share-modal-backdrop");
  if (backdrop) {
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) closeShareModal();
    });
  }

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeShareModal();
  });

  const embedSel = byId("embed-widget-select");
  if (embedSel) {
    embedSel.addEventListener("change", () => {
      state.embedPreset = embedSel.value;
      const box = byId("embed-code-box");
      if (box) box.value = getEmbedIframeHtml(state.embedPreset);
    });
  }

  const dlBtn = byId("download-svg-btn");
  if (dlBtn) dlBtn.addEventListener("click", downloadShareCardSvg);

  const copyIframeBtn = byId("copy-iframe-btn");
  if (copyIframeBtn) {
    copyIframeBtn.addEventListener("click", async () => {
      const box = byId("embed-code-box");
      const ok = await copyTextSafe(box ? box.value : getEmbedIframeHtml(state.embedPreset), box);
      const fb = byId("share-feedback");
      if (fb) fb.textContent = ok ? "Copied live <iframe> embed snippet to clipboard." : "Select the iframe box above to copy.";
    });
  }

  const copySubstackBtn = byId("copy-substack-btn");
  if (copySubstackBtn) {
    copySubstackBtn.addEventListener("click", async () => {
      const box = byId("substack-note-box");
      const ok = await copyTextSafe(box ? box.value : "", box);
      const fb = byId("share-feedback");
      if (fb) fb.textContent = ok ? "Copied Substack weekly research note (live scenario) to clipboard." : "Select the note box above to copy.";
    });
  }

  const copyXBtn = byId("copy-xthread-btn");
  if (copyXBtn) {
    copyXBtn.addEventListener("click", async () => {
      const box = byId("x-thread-box");
      const ok = await copyTextSafe(box ? box.value : "", box);
      const fb = byId("share-feedback");
      if (fb) fb.textContent = ok ? "Copied 6-post X thread (live scenario) to clipboard." : "Select the thread box above to copy.";
    });
  }
}

function applyDataset(dataset, { isLiveUpgrade = false } = {}) {
  state.dataset = dataset;
  const spot = safeNum(dataset?.market_stats?.solana?.spot_usd, 55.94);
  state.liveSpotUsd = spot;
  if (!state.userAdjustedPrice) {
    state.solPriceUsd = spot;
  }
  syncPriceControls();
  if (!state.rpcVerified) {
    state.stakingApyPct = safeNum(
      dataset?.mainnet_staking?.estimated_native_staking_apy_pct,
      DEFAULT_STAKING_APY_PCT
    );
  }
  const badge = byId("data-mode-badge");
  if (badge) {
    if (isLiveUpgrade) {
      badge.textContent = "Live CoinGecko API";
      badge.className = "tw-badge tw-badge-emerald";
    } else {
      badge.textContent = "Verified Snapshot";
      badge.className = "tw-badge tw-badge-neutral";
    }
  }
  renderAll();
}

/**
 * Mode 2 Localhost Background Probe — STRICTLY guarded so GitHub Pages produces ZERO 404s.
 */
async function probeLocalApiInBackground() {
  const host = window.location.hostname;
  const path = window.location.pathname;
  const isLocalHost = host === "localhost" || host === "127.0.0.1";
  const isRootMount = path === "/" || path === "/index.html";
  if (!isLocalHost || !isRootMount) return;

  try {
    const stRes = await fetch("/api/status", { cache: "no-store" });
    if (!stRes.ok) return;
    const st = await stRes.json();
    if (!st || !st.ok) return;

    const dsRes = await fetch("/api/dataset", { cache: "no-store" });
    if (!dsRes.ok) return;
    const srcHeader = dsRes.headers.get("X-TreasuryWatch-Source") || "";
    const liveDataset = await dsRes.json();
    if (liveDataset && Array.isArray(liveDataset.solana_companies)) {
      const isLive =
        srcHeader === "live-coingecko" ||
        srcHeader === "live-cache" ||
        Boolean(liveDataset.live_refreshed_at_utc);
      applyDataset(liveDataset, { isLiveUpgrade: isLive });
      const badge = byId("data-mode-badge");
      if (badge) {
        badge.textContent = isLive ? "Live CoinGecko API" : "Local Server · Snapshot";
        badge.className = isLive
          ? "tw-badge tw-badge-emerald"
          : "tw-badge tw-badge-neutral";
      }
    }
  } catch {
    // Graceful silent fallback to instant-painted snapshot
  }
}

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const embedParam = params.get("embed");
  if (embedParam === "card" || embedParam === "ladder" || embedParam === "mnav") {
    state.embedMode = embedParam;
  }
  const solParam = params.get("sol");
  if (
    solParam !== null &&
    solParam.trim() !== "" &&
    Number.isFinite(Number(solParam)) &&
    Number(solParam) > 0
  ) {
    state.solPriceUsd = clamp(Number(solParam), 20, 300);
    state.userAdjustedPrice = true;
  }

  wireEvents();

  // Step 1: Instant-Paint Snapshot Boot (< 20ms)
  try {
    const res = await fetch("./data/treasury_dataset.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const snapshot = await res.json();
    applyDataset(snapshot, { isLiveUpgrade: false });
  } catch (err) {
    const headline = byId("hero-headline");
    if (headline) headline.textContent = "Unable to load treasury_dataset.json";
    const deck = byId("hero-deck");
    if (deck) deck.textContent = String(err?.message || err);
    return;
  }

  // Step 2: Non-blocking background Mode 2 probe (strictly localhost / 127.0.0.1 root only)
  probeLocalApiInBackground();
}

boot();
