/**
 * TreasuryWatch Sol — Pure Zero-Dependency Vector SVG Chart Renderer
 * Strictly uses document.createElementNS + setAttribute + textContent only.
 * Warm Financial-Times / Economist editorial palette.
 */

import {
  clamp,
  formatMnav,
  formatPct,
  formatSolCompact,
  formatUsdCompact,
  formatUsdPrice,
  reconstructPriceHistory365d,
  safeNum,
} from "./risk_engine.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";

const PALETTE = {
  paper: "#FAF8F5",
  card: "#FFFFFF",
  rule: "#E5E0D8",
  ruleSoft: "#EFEAE1",
  ink: "#141413",
  inkSecondary: "#57534E",
  inkMuted: "#78716C",
  crimson: "#B91C1C",
  crimsonSoft: "#FEE2E2",
  emerald: "#047857",
  emeraldSoft: "#D1FAE5",
  amber: "#B45309",
  amberSoft: "#FEF3C7",
  slate: "#334155",
  wash: "#F4EFE6",
};

function el(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      node.setAttribute(k, String(v));
    }
  }
  if (text !== null && text !== undefined) {
    node.textContent = String(text);
  }
  return node;
}

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function addTooltip(node, text) {
  node.appendChild(el("title", {}, text));
  return node;
}

function shortTicker(symbol) {
  return String(symbol || "").trim() || "—";
}

function truncateText(text, maxLen) {
  const s = String(text || "").trim();
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

/**
 * Chart 1: Interactive Breakeven Ladder SVG
 * Horizontal ladder of every tracked active company's avg cost basis ($109 -> $233)
 * vs a bold draggable vertical SOL scenario price reference line.
 */
export function renderBreakevenLadderSvg(container, evalCompanies, solPriceUsd, options = {}) {
  if (!container) return null;
  clearNode(container);

  const price = Math.max(0.01, safeNum(solPriceUsd, 55.94));
  const tracked = (Array.isArray(evalCompanies) ? evalCompanies : [])
    .filter((c) => c && c.is_active !== false && safeNum(c.avg_cost_per_sol, 0) > 0)
    .sort((a, b) => safeNum(a.avg_cost_per_sol, 0) - safeNum(b.avg_cost_per_sol, 0));

  if (tracked.length === 0) {
    const emptySvg = el("svg", { viewBox: "0 0 800 120", class: "tw-svg" });
    emptySvg.appendChild(
      el("text", { x: 400, y: 64, "text-anchor": "middle", fill: PALETTE.inkMuted, "font-size": 14 }, "No tracked corporate cost-basis entries.")
    );
    container.appendChild(emptySvg);
    return emptySvg;
  }

  const compact = Boolean(options.compact);
  const rows = tracked;
  const weightedAvg = safeNum(options.weightedAvgCost, 184.21);

  const W = 920;
  const rowH = compact ? 24 : 30;
  const padTop = 62;
  const padBottom = 64;
  const H = padTop + rows.length * rowH + padBottom;

  const leftLabelW = 248;
  const rightLabelW = 148;
  const plotX = leftLabelW;
  const plotW = W - leftLabelW - rightLabelW;
  // Stable axisMax (independent of slider price <= $300) prevents axis jumps while dragging
  const maxCost = Math.max(...rows.map((r) => safeNum(r.avg_cost_per_sol, 0)), weightedAvg, 240);
  const axisMax = Math.max(300, Math.ceil((Math.max(maxCost, price > 300 ? price : 0) + 15) / 50) * 50);
  const xFor = (p) => plotX + clamp(p / axisMax, 0, 1) * plotW;

  const svg = el("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "tw-svg tw-ladder-svg",
    role: "img",
    "aria-label": `Corporate Solana treasury breakeven ladder comparing ${rows.length} companies against ${formatUsdPrice(price)} SOL`,
  });

  // Hatch patterns for Reconstructed basis distinction
  const defs = el("defs");
  const makeHatch = (id, strokeColor, bgColor) => {
    const pat = el("pattern", {
      id,
      width: 7,
      height: 7,
      patternTransform: "rotate(45 0 0)",
      patternUnits: "userSpaceOnUse",
    });
    pat.appendChild(el("rect", { width: 7, height: 7, fill: bgColor }));
    pat.appendChild(el("line", { x1: 0, y1: 0, x2: 0, y2: 7, stroke: strokeColor, "stroke-width": 2.4 }));
    return pat;
  };
  defs.appendChild(makeHatch("hatch-crimson", "#B91C1C", "#FDE8E8"));
  defs.appendChild(makeHatch("hatch-emerald", "#047857", "#D1FAE5"));
  svg.appendChild(defs);

  // Legend row at top
  const legendY = 20;
  const legendItems = [
    { x: 12, fill: PALETTE.crimson, label: "Underwater · Disclosed" },
    { x: 172, fill: "url(#hatch-crimson)", stroke: PALETTE.crimson, label: "Underwater · Reconstructed" },
    { x: 356, fill: PALETTE.emerald, label: "Profitable · Disclosed" },
    { x: 512, fill: "url(#hatch-emerald)", stroke: PALETTE.emerald, label: "Profitable · Reconstructed" },
  ];
  for (const item of legendItems) {
    svg.appendChild(
      el("rect", {
        x: item.x,
        y: legendY - 10,
        width: 12,
        height: 12,
        rx: 2,
        fill: item.fill,
        stroke: item.stroke || "none",
        "stroke-width": item.stroke ? 1 : 0,
      })
    );
    svg.appendChild(
      el("text", { x: item.x + 17, y: legendY, fill: PALETTE.inkSecondary, "font-size": 11.5, "font-weight": 500 }, item.label)
    );
  }

  const canDrag = typeof options.onPriceDrag === "function";
  const canSelect = typeof options.onSelectCompany === "function";
  const hintText =
    canDrag && canSelect
      ? "Drag vertical SOL line ⇄ or click any row"
      : canDrag
        ? "Drag vertical SOL line ⇄"
        : canSelect
          ? "Click any row to inspect filings"
          : "";
  if (hintText) {
    svg.appendChild(
      el("text", { x: W - 12, y: legendY, "text-anchor": "end", fill: PALETTE.inkMuted, "font-size": 11, "font-style": "italic" }, hintText)
    );
  }

  // Alternating row background stripes first (behind gridlines & reference lines)
  rows.forEach((_, idx) => {
    const y = padTop + idx * rowH;
    svg.appendChild(
      el("rect", {
        x: 6,
        y: y,
        width: W - 12,
        height: rowH,
        rx: 2,
        fill: idx % 2 === 0 ? PALETTE.card : PALETTE.paper,
      })
    );
  });

  // Gridlines & price axis ticks
  const tickStep = axisMax <= 300 ? 50 : 60;
  for (let p = 0; p <= axisMax; p += tickStep) {
    const gx = xFor(p);
    svg.appendChild(
      el("line", {
        x1: gx.toFixed(1),
        y1: padTop - 6,
        x2: gx.toFixed(1),
        y2: H - padBottom + 6,
        stroke: p === 0 ? PALETTE.inkMuted : PALETTE.ruleSoft,
        "stroke-width": p === 0 ? 1.2 : 1,
      })
    );
    svg.appendChild(
      el(
        "text",
        {
          x: gx.toFixed(1),
          y: H - padBottom + 20,
          "text-anchor": "middle",
          fill: PALETTE.inkMuted,
          "font-size": 11,
          class: "tw-tabular",
        },
        `$${p}`
      )
    );
  }

  // Axis caption
  svg.appendChild(
    el(
      "text",
      {
        x: plotX + plotW / 2,
        y: H - 6,
        "text-anchor": "middle",
        fill: PALETTE.inkSecondary,
        "font-size": 11,
        "font-weight": 600,
      },
      "Average Entry Cost Basis per SOL (USD)"
    )
  );

  // Render company rows (transparent hover hit-rect so gridlines show through cleanly)
  rows.forEach((c, idx) => {
    const y = padTop + idx * rowH;
    const isUnderwater = Boolean(c.is_underwater);
    const isDisclosed = c.basis_mode === "disclosed";
    const avgCost = safeNum(c.avg_cost_per_sol, 0);
    const barEndX = xFor(avgCost);
    const barW = Math.max(3, barEndX - plotX);

    const rowAttrs = canSelect
      ? { class: "tw-ladder-row", tabindex: "0", role: "button" }
      : { class: "tw-ladder-row" };
    const rowGroup = el("g", rowAttrs);
    const tip = `${c.name} (${c.symbol}) — ${formatSolCompact(c.holdings_sol)} | Avg Cost ${formatUsdPrice(avgCost)} (${c.basis_mode}) | PnL ${formatPct(c.unrealized_pnl_pct)} (${formatUsdCompact(c.unrealized_pnl_usd, { signed: true })})`;
    addTooltip(rowGroup, tip);

    // Transparent hover hit area
    rowGroup.appendChild(
      el("rect", {
        x: 6,
        y: y,
        width: W - 12,
        height: rowH,
        rx: 2,
        fill: "transparent",
      })
    );

    // Left ticker + company name
    rowGroup.appendChild(
      el(
        "text",
        {
          x: 14,
          y: y + rowH * 0.65,
          fill: PALETTE.ink,
          "font-size": compact ? 11 : 11.5,
          "font-weight": 700,
          class: "tw-mono",
        },
        shortTicker(c.symbol)
      )
    );
    rowGroup.appendChild(
      el(
        "text",
        {
          x: 84,
          y: y + rowH * 0.65,
          fill: PALETTE.inkSecondary,
          "font-size": compact ? 11 : 11.5,
        },
        truncateText(c.name, 20)
      )
    );

    // Bar track
    const barH = compact ? 13 : 16;
    const barY = y + (rowH - barH) / 2;
    rowGroup.appendChild(
      el("rect", {
        x: plotX,
        y: barY,
        width: plotW,
        height: barH,
        rx: 2,
        fill: "#F3EFE8",
        "fill-opacity": 0.65,
      })
    );

    // Bar fill
    const fillAttr = isUnderwater
      ? isDisclosed
        ? PALETTE.crimson
        : "url(#hatch-crimson)"
      : isDisclosed
        ? PALETTE.emerald
        : "url(#hatch-emerald)";
    const strokeAttr = isUnderwater ? PALETTE.crimson : PALETTE.emerald;

    rowGroup.appendChild(
      el("rect", {
        x: plotX,
        y: barY,
        width: barW.toFixed(1),
        height: barH,
        rx: 2,
        fill: fillAttr,
        stroke: isDisclosed ? "none" : strokeAttr,
        "stroke-width": isDisclosed ? 0 : 1,
      })
    );

    // Marker cap on bar end
    rowGroup.appendChild(
      el("circle", {
        cx: barEndX.toFixed(1),
        cy: (barY + barH / 2).toFixed(1),
        r: isDisclosed ? 3.5 : 3,
        fill: strokeAttr,
        stroke: PALETTE.card,
        "stroke-width": 1.2,
      })
    );

    // Right column: Avg cost + rally/cushion badge
    const statusText = isUnderwater
      ? `${formatUsdPrice(avgCost, 0)} (${formatPct(c.rally_to_breakeven_pct, { signed: true, decimals: 0 })})`
      : `${formatUsdPrice(avgCost, 0)} (Profit +${safeNum(c.cushion_above_cost_pct, 0).toFixed(0)}%)`;

    rowGroup.appendChild(
      el(
        "text",
        {
          x: W - 14,
          y: y + rowH * 0.65,
          "text-anchor": "end",
          fill: isUnderwater ? PALETTE.crimson : PALETTE.emerald,
          "font-size": compact ? 11 : 11.5,
          "font-weight": 600,
          class: "tw-tabular",
        },
        statusText
      )
    );

    if (canSelect) {
      rowGroup.style.cursor = "pointer";
      rowGroup.addEventListener("click", () => options.onSelectCompany(c.symbol));
      rowGroup.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          options.onSelectCompany(c.symbol);
        }
      });
    }

    svg.appendChild(rowGroup);
  });

  // Corporate weighted average vertical reference line (bottom badge avoids any overlap with top SOL pill)
  if (weightedAvg > 0 && weightedAvg <= axisMax) {
    const wx = xFor(weightedAvg);
    const wBadgeW = 92;
    const wBadgeX = clamp(wx - wBadgeW / 2, plotX, plotX + plotW - wBadgeW);
    const wBadgeY = H - padBottom + 25;
    svg.appendChild(
      el("line", {
        x1: wx.toFixed(1),
        y1: padTop - 8,
        x2: wx.toFixed(1),
        y2: wBadgeY,
        stroke: PALETTE.amber,
        "stroke-width": 1.6,
        "stroke-dasharray": "4,3",
      })
    );
    svg.appendChild(
      el("rect", {
        x: wBadgeX.toFixed(1),
        y: wBadgeY,
        width: wBadgeW,
        height: 18,
        rx: 3,
        fill: PALETTE.amberSoft,
        stroke: PALETTE.amber,
        "stroke-width": 1,
      })
    );
    svg.appendChild(
      el(
        "text",
        {
          x: (wBadgeX + wBadgeW / 2).toFixed(1),
          y: wBadgeY + 12.5,
          "text-anchor": "middle",
          fill: PALETTE.amber,
          "font-size": 10.5,
          "font-weight": 700,
          class: "tw-tabular tw-wtd-avg-label",
        },
        `Wtd Avg ${formatUsdPrice(weightedAvg, 0)}`
      )
    );
  }

  // Draggable vertical SOL price reference line
  const spotX = xFor(price);
  const refGroup = el("g", { class: "tw-drag-line" });
  refGroup.appendChild(
    el("line", {
      x1: spotX.toFixed(1),
      y1: padTop - 12,
      x2: spotX.toFixed(1),
      y2: H - padBottom + 8,
      stroke: PALETTE.ink,
      "stroke-width": 2.4,
      "stroke-dasharray": "6,3",
    })
  );

  // Wide invisible drag hit target
  const hitRect = el("rect", {
    x: (spotX - 18).toFixed(1),
    y: padTop - 34,
    width: 36,
    height: H - padTop - padBottom + 44,
    fill: "transparent",
    class: "tw-drag-hit",
  });
  refGroup.appendChild(hitRect);

  const pillW = 108;
  const pillX = clamp(spotX - pillW / 2, plotX - 10, W - rightLabelW - pillW + 24);
  refGroup.appendChild(
    el("rect", {
      x: pillX.toFixed(1),
      y: padTop - 34,
      width: pillW,
      height: 21,
      rx: 3,
      fill: PALETTE.ink,
    })
  );
  refGroup.appendChild(
    el(
      "text",
      {
        x: (pillX + pillW / 2).toFixed(1),
        y: padTop - 20,
        "text-anchor": "middle",
        fill: PALETTE.paper,
        "font-size": 11,
        "font-weight": 700,
        class: "tw-tabular tw-spot-pill-label",
      },
      `SOL ${formatUsdPrice(price)} ⇄`
    )
  );

  svg.appendChild(refGroup);

  // Interactive pointer drag — measures live SVG inside persistent container (survives re-renders!)
  if (canDrag) {
    refGroup.style.cursor = "ew-resize";
    refGroup.style.touchAction = "none";

    const priceFromClientX = (clientX) => {
      const liveSvg =
        (container.isConnected ? container.querySelector("svg.tw-ladder-svg") : null) ||
        document.querySelector("svg.tw-ladder-svg") ||
        svg;
      const rect = liveSvg.getBoundingClientRect();
      if (!rect.width) return null;
      const svgX = ((clientX - rect.left) / rect.width) * W;
      const ratio = clamp((svgX - plotX) / plotW, 0, 1);
      return Math.round(clamp(ratio * axisMax, 20, 300));
    };

    refGroup.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      let lastEmitted = Math.round(price);

      const onMove = (moveEv) => {
        moveEv.preventDefault();
        const nextPrice = priceFromClientX(moveEv.clientX);
        if (nextPrice !== null && nextPrice !== lastEmitted) {
          lastEmitted = nextPrice;
          options.onPriceDrag(nextPrice);
        }
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    });
  }

  container.appendChild(svg);
  return svg;
}

/**
 * Chart 2: Corporate Accumulation Wave vs CoinGecko Historical SOL Price
 * Plots all 148 dated corporate buys/sells (bubble size ~ sqrt(SOL)) overlaid on
 * CoinGecko's SOL price curve, highlighting the 2025-Q3 $150-$232 buying frenzy.
 */
export function renderAccumulationVsPriceSvg(container, solPriceSeries180d, companies, options = {}) {
  if (!container) return null;
  clearNode(container);

  const s180 = Array.isArray(solPriceSeries180d) ? solPriceSeries180d : [];
  const dailyLogReturns = Array.isArray(options.dailyLogReturns) ? options.dailyLogReturns : [];
  const solPriceUsd = safeNum(options.solPriceUsd, s180.length ? s180[s180.length - 1][1] : 55.94);
  const windowMode = options.windowMode === "180d" ? "180d" : "all";

  const full365 = reconstructPriceHistory365d({
    daily_series_180d: s180,
    daily_log_returns_365d: dailyLogReturns,
  });

  // Collect all dated transactions
  const allTxs = [];
  for (const c of Array.isArray(companies) ? companies : []) {
    for (const tx of Array.isArray(c?.transactions) ? c.transactions : []) {
      const ts = safeNum(tx.date_ms, 0);
      const px = safeNum(tx.implied_unit_price_usd, 0);
      const chg = safeNum(tx.holding_net_change, 0);
      if (ts > 0 && px > 0 && chg !== 0) {
        allTxs.push({
          date_ms: ts,
          date_iso: tx.date_iso || new Date(ts).toISOString().slice(0, 10),
          price: px,
          price_source: String(tx.price_source || ""),
          change_sol: chg,
          abs_sol: Math.abs(chg),
          is_buy: chg >= 0,
          symbol: c.symbol || "",
          name: c.name || "",
          value_usd: safeNum(tx.implied_value_usd, Math.abs(chg) * px),
        });
      }
    }
  }
  allTxs.sort((a, b) => a.date_ms - b.date_ms);

  const first180Ts = s180.length > 0 ? Number(s180[0][0]) : Date.now() - 180 * 86400000;
  const last180Ts = s180.length > 0 ? Number(s180[s180.length - 1][0]) : Date.now();

  const visibleTxs =
    windowMode === "180d" ? allTxs.filter((t) => t.date_ms >= first180Ts) : allTxs;

  const minTs =
    windowMode === "180d"
      ? first180Ts
      : Math.min(
          full365.length > 0 ? full365[0][0] : first180Ts,
          visibleTxs.length > 0 ? visibleTxs[0].date_ms : first180Ts
        );
  const maxTs = Math.max(last180Ts, visibleTxs.length > 0 ? visibleTxs[visibleTxs.length - 1].date_ms : last180Ts);
  const tsSpan = Math.max(86400000, maxTs - minTs);

  const priceCandidates = [
    solPriceUsd,
    ...visibleTxs.map((t) => t.price),
    ...(windowMode === "180d" ? s180 : full365).map((p) => p[1]),
  ];
  const maxPrice = Math.max(280, Math.ceil((Math.max(...priceCandidates, 250) + 20) / 50) * 50);

  const W = 920;
  const H = 372;
  const padL = 56;
  const padR = 26;
  const padT = 46;
  const padB = 48;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xForTs = (ts) => padL + clamp((ts - minTs) / tsSpan, 0, 1) * plotW;
  const yForPrice = (p) => padT + plotH - clamp(p / maxPrice, 0, 1) * plotH;

  const svg = el("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "tw-svg tw-accum-svg",
    role: "img",
    "aria-label": `Corporate SOL purchases overlaid on CoinGecko SOL price trajectory (${visibleTxs.length} filings)`,
  });

  const weightedAvgCost = safeNum(options.weightedAvgCost, 184.21);
  const scenarioColor = solPriceUsd >= weightedAvgCost ? PALETTE.emerald : PALETTE.crimson;

  // Top Legend
  const legendItems = [
    { x: padL, type: "circle", fill: PALETTE.amber, label: "Corporate Buy (bubble ∝ SOL)" },
    { x: padL + 225, type: "circle", fill: PALETTE.crimson, label: "Corporate Sell / Exit" },
    { x: padL + 388, type: "line", stroke: PALETTE.ink, label: "CoinGecko Daily SOL Price" },
    { x: padL + 575, type: "dash", stroke: scenarioColor, label: `Scenario SOL ${formatUsdPrice(solPriceUsd)}` },
  ];
  for (const item of legendItems) {
    if (item.type === "circle") {
      svg.appendChild(el("circle", { cx: item.x + 5, cy: 17, r: 5, fill: item.fill, "fill-opacity": 0.72, stroke: item.fill, "stroke-width": 1.2 }));
    } else {
      svg.appendChild(
        el("line", {
          x1: item.x,
          y1: 17,
          x2: item.x + 14,
          y2: 17,
          stroke: item.stroke,
          "stroke-width": 2.2,
          "stroke-dasharray": item.type === "dash" ? "4,3" : null,
        })
      );
    }
    svg.appendChild(
      el("text", { x: item.x + 19, y: 21, fill: PALETTE.inkSecondary, "font-size": 11.5 }, item.label)
    );
  }

  // Highlight 2025-Q3 Peak Buying Wave band in "all" mode
  if (windowMode === "all") {
    const q3Start = Date.UTC(2025, 6, 1);
    const q3End = Date.UTC(2025, 9, 1);
    if (q3End > minTs && q3Start < maxTs) {
      const q3BoughtSol = visibleTxs
        .filter((t) => t.is_buy && t.date_ms >= q3Start && t.date_ms < q3End)
        .reduce((s, t) => s + t.abs_sol, 0);
      const bx1 = xForTs(Math.max(q3Start, minTs));
      const bx2 = xForTs(Math.min(q3End, maxTs));
      svg.appendChild(
        el("rect", {
          x: bx1.toFixed(1),
          y: padT,
          width: Math.max(8, bx2 - bx1).toFixed(1),
          height: plotH,
          fill: "#FEF3C7",
          "fill-opacity": 0.52,
        })
      );
      svg.appendChild(
        el(
          "text",
          {
            x: ((bx1 + bx2) / 2).toFixed(1),
            y: padT + 16,
            "text-anchor": "middle",
            fill: PALETTE.amber,
            "font-size": 10.5,
            "font-weight": 700,
          },
          "2025-Q3 Peak Wave"
        )
      );
      svg.appendChild(
        el(
          "text",
          {
            x: ((bx1 + bx2) / 2).toFixed(1),
            y: padT + 29,
            "text-anchor": "middle",
            fill: PALETTE.amber,
            "font-size": 10,
          },
          `${formatSolCompact(q3BoughtSol)} bought`
        )
      );
    }
  }

  // Horizontal Y-axis gridlines
  const yStep = maxPrice <= 300 ? 50 : 60;
  for (let p = 0; p <= maxPrice; p += yStep) {
    const gy = yForPrice(p);
    svg.appendChild(
      el("line", {
        x1: padL,
        y1: gy.toFixed(1),
        x2: W - padR,
        y2: gy.toFixed(1),
        stroke: p === 0 ? PALETTE.inkMuted : PALETTE.ruleSoft,
        "stroke-width": p === 0 ? 1.2 : 1,
      })
    );
    svg.appendChild(
      el(
        "text",
        {
          x: padL - 8,
          y: (gy + 4).toFixed(1),
          "text-anchor": "end",
          fill: PALETTE.inkMuted,
          "font-size": 11,
          class: "tw-tabular",
        },
        `$${p}`
      )
    );
  }

  // X-axis date ticks (6 clean dates)
  const tickCount = 6;
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  for (let i = 0; i <= tickCount; i++) {
    const ts = minTs + (tsSpan * i) / tickCount;
    const gx = xForTs(ts);
    const dt = new Date(ts);
    const lbl = `${monthNames[dt.getUTCMonth()]} '${String(dt.getUTCFullYear()).slice(-2)}`;
    svg.appendChild(
      el("line", {
        x1: gx.toFixed(1),
        y1: padT + plotH,
        x2: gx.toFixed(1),
        y2: padT + plotH + 5,
        stroke: PALETTE.inkMuted,
        "stroke-width": 1,
      })
    );
    svg.appendChild(
      el(
        "text",
        {
          x: gx.toFixed(1),
          y: padT + plotH + 20,
          "text-anchor": i === 0 ? "start" : i === tickCount ? "end" : "middle",
          fill: PALETTE.inkMuted,
          "font-size": 11,
        },
        lbl
      )
    );
  }

  // Pre-365d CoinGecko historical daily close bridge (strictly within 730d history window, excluding OTC/disclosed discounts)
  const curve365 = windowMode === "180d" ? s180 : full365;
  if (windowMode === "all" && curve365.length > 0) {
    const cg730Cutoff = last180Ts - 730 * 86400000;
    const byDate = new Map();
    for (const t of visibleTxs) {
      if (
        t.date_ms < curve365[0][0] &&
        t.date_ms >= cg730Cutoff &&
        t.price_source === "coingecko_daily_close"
      ) {
        if (!byDate.has(t.date_iso)) byDate.set(t.date_iso, [t.date_ms, t.price]);
      }
    }
    const prePts = [...byDate.values()].sort((a, b) => a[0] - b[0]);
    if (prePts.length > 0) {
      prePts.push(curve365[0]);
      const dPre = prePts
        .map(([t, p], i) => `${i === 0 ? "M" : "L"}${xForTs(t).toFixed(1)},${yForPrice(p).toFixed(1)}`)
        .join(" ");
      svg.appendChild(
        el("path", {
          d: dPre,
          fill: "none",
          stroke: PALETTE.inkMuted,
          "stroke-width": 1.6,
          "stroke-dasharray": "4,3",
        })
      );
    }
  }

  // Main CoinGecko daily SOL price area + line
  if (curve365.length > 1) {
    const dLine = curve365
      .map(([t, p], i) => `${i === 0 ? "M" : "L"}${xForTs(t).toFixed(1)},${yForPrice(p).toFixed(1)}`)
      .join(" ");
    const firstX = xForTs(curve365[0][0]).toFixed(1);
    const lastX = xForTs(curve365[curve365.length - 1][0]).toFixed(1);
    const baseY = yForPrice(0).toFixed(1);
    svg.appendChild(
      el("path", {
        d: `${dLine} L${lastX},${baseY} L${firstX},${baseY} Z`,
        fill: PALETTE.ink,
        "fill-opacity": 0.05,
      })
    );
    svg.appendChild(
      el("path", {
        d: dLine,
        fill: "none",
        stroke: PALETTE.ink,
        "stroke-width": 2.1,
      })
    );
  }

  // Plot all dated corporate transactions as sized bubbles (largest first underneath smaller ones)
  const maxAbsSol = Math.max(...visibleTxs.map((t) => t.abs_sol), 1);
  const drawOrder = [...visibleTxs].sort((a, b) => b.abs_sol - a.abs_sol);
  for (const tx of drawOrder) {
    const cx = xForTs(tx.date_ms);
    const cy = yForPrice(tx.price);
    const r = clamp(3.5 + Math.sqrt(tx.abs_sol / maxAbsSol) * 18.5, 3.5, 22);
    const fill = tx.is_buy ? PALETTE.amber : PALETTE.crimson;
    const bubble = el("circle", {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: r.toFixed(1),
      fill,
      "fill-opacity": tx.is_buy ? 0.42 : 0.65,
      stroke: fill,
      "stroke-width": tx.is_buy ? 1.2 : 1.8,
      class: "tw-tx-bubble",
    });
    addTooltip(
      bubble,
      `${tx.date_iso} · ${tx.name} (${tx.symbol}) · ${tx.is_buy ? "BUY" : "SELL"} ${formatSolCompact(tx.abs_sol)} @ ${formatUsdPrice(tx.price)} (${formatUsdCompact(tx.value_usd)})`
    );
    svg.appendChild(bubble);
  }

  // Horizontal scenario SOL price reference line + badge placed in open whitespace
  const sy = yForPrice(solPriceUsd);
  const badgeW = 116;
  const placeBadgeLeft = windowMode === "all" && solPriceUsd < 135;
  const badgeX = placeBadgeLeft ? padL + 8 : W - padR - badgeW - 2;
  const badgeY = clamp(sy - 22, padT + 4, padT + plotH - 22);
  svg.appendChild(
    el("line", {
      x1: padL,
      y1: sy.toFixed(1),
      x2: W - padR,
      y2: sy.toFixed(1),
      stroke: scenarioColor,
      "stroke-width": 1.7,
      "stroke-dasharray": "6,4",
    })
  );
  svg.appendChild(
    el("rect", {
      x: badgeX.toFixed(1),
      y: badgeY.toFixed(1),
      width: badgeW,
      height: 19,
      rx: 2,
      fill: scenarioColor,
    })
  );
  svg.appendChild(
    el(
      "text",
      {
        x: (badgeX + badgeW / 2).toFixed(1),
        y: (badgeY + 13).toFixed(1),
        "text-anchor": "middle",
        fill: "#FFFFFF",
        "font-size": 10.5,
        "font-weight": 700,
        class: "tw-tabular",
      },
      `Scenario ${formatUsdPrice(solPriceUsd)}`
    )
  );

  // Editorial annotation for SKYA.US capitulation exit if visible (derived dynamically)
  const skyaExit = visibleTxs.find((t) => t.symbol === "SKYA.US" && !t.is_buy && t.abs_sol > 1e6);
  if (skyaExit) {
    const ex = xForTs(skyaExit.date_ms);
    const ey = yForPrice(skyaExit.price);
    const labelX = clamp(ex - 96, padL + 8, W - padR - 148);
    const labelY = clamp(ey - 34, padT + 18, padT + plotH - 40);
    svg.appendChild(
      el("line", {
        x1: (labelX + 54).toFixed(1),
        y1: (labelY + 6).toFixed(1),
        x2: ex.toFixed(1),
        y2: (ey - 6).toFixed(1),
        stroke: PALETTE.crimson,
        "stroke-width": 1.1,
      })
    );
    svg.appendChild(
      el(
        "text",
        {
          x: labelX.toFixed(1),
          y: labelY.toFixed(1),
          fill: PALETTE.crimson,
          "font-size": 10.5,
          "font-weight": 700,
        },
        `SKYA full exit (-${formatSolCompact(skyaExit.abs_sol)} @ ${formatUsdPrice(skyaExit.price, 0)})`
      )
    );
  }

  // Bottom editorial caption
  svg.appendChild(
    el(
      "text",
      {
        x: padL,
        y: H - 8,
        fill: PALETTE.inkMuted,
        "font-size": 10.5,
      },
      windowMode === "180d"
        ? `Showing exact CoinGecko 180-day daily SOL closes & ${visibleTxs.length} recent corporate filings`
        : `Dashed line (2024–2025): CoinGecko filing-day SOL closes · Solid ink line (365d): CoinGecko daily closes · ${visibleTxs.length} filings plotted`
    )
  );

  container.appendChild(svg);
  return svg;
}

/**
 * Chart 3: Side-by-side Editorial Comparison SVG
 * (a) Pure-Play US DAT mNAV (0.06x - 0.78x) vs 1.00x NAV parity line
 * (b) Corporate Treasury Aggregate Drawdown across SOL vs ETH vs BTC
 */
export function renderMnavAndCrossAssetSvg(container, evalCompanies, benchmarks, options = {}) {
  if (!container) return null;
  clearNode(container);

  const list = Array.isArray(evalCompanies) ? evalCompanies : [];
  const purePlays = list
    .filter((c) => c && c.cohort === "Pure-Play DAT" && c.implied_mnav !== null && Number.isFinite(c.implied_mnav))
    .sort((a, b) => b.implied_mnav - a.implied_mnav);

  const ppMcap = purePlays.reduce((s, c) => s + safeNum(c.market_cap_usd, 0), 0);
  const ppVal = purePlays.reduce((s, c) => s + safeNum(c.value_at_price_usd, 0), 0);
  const aggMnav = ppVal > 0 ? ppMcap / ppVal : null;

  const activeTracked = list.filter((c) => c && c.is_active !== false && c.has_basis);
  const solTotHoldings = activeTracked.reduce((s, c) => s + safeNum(c.holdings_sol, 0), 0);
  const solTotVal = activeTracked.reduce((s, c) => s + safeNum(c.value_at_price_usd, 0), 0);
  const solTotCost = activeTracked.reduce((s, c) => s + safeNum(c.cost_basis_usd, 0), 0);
  const solWeightedAvg = solTotHoldings > 0 ? solTotCost / solTotHoldings : 184.21;
  const solAggPnlPct = solTotCost > 0 ? (solTotVal / solTotCost - 1) * 100 : -69.66;
  const solUwCount = activeTracked.filter((c) => c.is_underwater).length;
  const solCircDomPct = safeNum(options.corporateSharePct, 3.17);

  const ethBench = benchmarks?.ethereum || {};
  const btcBench = benchmarks?.bitcoin || {};
  const ethPnlPct = safeNum(ethBench.disclosed_aggregate_pnl_pct, -49.9);
  const btcPnlPct = safeNum(btcBench.disclosed_aggregate_pnl_pct, -42.06);

  const mnavRows = [
    ...purePlays.map((c) => ({
      label: c.symbol.replace(/\.US$/, ""),
      sub: `${formatUsdCompact(c.market_cap_usd, { decimals: 1 })} / ${formatUsdCompact(c.value_at_price_usd, { decimals: 1 })}`,
      mnav: c.implied_mnav,
      isAgg: false,
      name: c.name,
    })),
    ...(aggMnav !== null
      ? [
          {
            label: "COHORT",
            sub: `${formatUsdCompact(ppMcap, { decimals: 1 })} / ${formatUsdCompact(ppVal, { decimals: 1 })}`,
            mnav: aggMnav,
            isAgg: true,
            name: "Pure-Play US DAT Aggregate",
          },
        ]
      : []),
  ];

  const mTop = 58;
  const mRowH = 31;
  const W = 920;
  const H = Math.max(356, mTop + mnavRows.length * mRowH + 46);
  const svg = el("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "tw-svg tw-mnav-svg",
    role: "img",
    "aria-label": "Pure-play Solana DAT mNAV discount vs 1.00x parity and cross-asset SOL ETH BTC corporate treasury drawdown",
  });

  // Panel dividers
  const leftW = 505;
  const rightX = 532;
  const rightW = W - rightX - 8;

  // === LEFT PANEL: Pure-Play US DAT mNAV ===
  svg.appendChild(
    el("text", { x: 10, y: 22, fill: PALETTE.ink, "font-family": "Georgia, serif", "font-size": 15, "font-weight": 700 }, "A. Pure-Play US DAT Implied mNAV vs 1.00× Parity")
  );
  svg.appendChild(
    el("text", { x: 10, y: 39, fill: PALETTE.inkMuted, "font-size": 11 }, "Equity Market Cap ÷ SOL Treasury Value · Below 1.00× = equity trades at a discount to raw SOL")
  );

  const mMax = Math.max(1.25, Math.ceil((Math.max(...mnavRows.map((r) => r.mnav), 1.05) + 0.1) * 4) / 4);
  const mPlotX = 82;
  const mPlotW = leftW - mPlotX - 96;
  const xMnav = (v) => mPlotX + clamp(v / mMax, 0, 1) * mPlotW;

  // Shaded discount zone (0 -> 1.00x)
  const parityX = xMnav(1.0);
  svg.appendChild(
    el("rect", {
      x: mPlotX,
      y: mTop - 4,
      width: (parityX - mPlotX).toFixed(1),
      height: mnavRows.length * mRowH + 8,
      fill: "#FEF2F2",
      "fill-opacity": 0.55,
    })
  );

  // Parity vertical reference line
  svg.appendChild(
    el("line", {
      x1: parityX.toFixed(1),
      y1: mTop - 8,
      x2: parityX.toFixed(1),
      y2: mTop + mnavRows.length * mRowH + 10,
      stroke: PALETTE.ink,
      "stroke-width": 1.8,
      "stroke-dasharray": "5,3",
    })
  );
  svg.appendChild(
    el(
      "text",
      {
        x: parityX.toFixed(1),
        y: mTop + mnavRows.length * mRowH + 26,
        "text-anchor": "middle",
        fill: PALETTE.ink,
        "font-size": 11,
        "font-weight": 700,
      },
      "1.00× Parity"
    )
  );
  svg.appendChild(
    el("text", { x: mPlotX, y: mTop + mnavRows.length * mRowH + 26, fill: PALETTE.inkMuted, "font-size": 10.5 }, "0.0×")
  );
  svg.appendChild(
    el("text", { x: xMnav(0.5).toFixed(1), y: mTop + mnavRows.length * mRowH + 26, "text-anchor": "middle", fill: PALETTE.inkMuted, "font-size": 10.5 }, "0.50×")
  );

  mnavRows.forEach((r, idx) => {
    const y = mTop + idx * mRowH;
    const barEnd = xMnav(r.mnav);
    const barW = Math.max(4, barEnd - mPlotX);
    const fill = r.isAgg
      ? PALETTE.ink
      : r.mnav < 0.35
        ? PALETTE.crimson
        : r.mnav < 1.0
          ? PALETTE.amber
          : PALETTE.emerald;

    const g = el("g");
    addTooltip(g, `${r.name}: ${formatMnav(r.mnav)} implied mNAV (${r.sub})`);

    if (r.isAgg) {
      g.appendChild(
        el("line", {
          x1: 10,
          y1: y - 3,
          x2: leftW - 10,
          y2: y - 3,
          stroke: PALETTE.rule,
          "stroke-width": 1,
        })
      );
    }

    g.appendChild(
      el(
        "text",
        {
          x: 10,
          y: y + 19,
          fill: r.isAgg ? PALETTE.ink : PALETTE.inkSecondary,
          "font-size": 11.5,
          "font-weight": 700,
          class: "tw-mono",
        },
        r.label
      )
    );
    g.appendChild(
      el("rect", {
        x: mPlotX,
        y: y + 6,
        width: mPlotW,
        height: 16,
        rx: 2,
        fill: "#EFEAE1",
        "fill-opacity": 0.6,
      })
    );
    g.appendChild(
      el("rect", {
        x: mPlotX,
        y: y + 6,
        width: barW.toFixed(1),
        height: 16,
        rx: 2,
        fill,
      })
    );
    g.appendChild(
      el(
        "text",
        {
          x: (mPlotX + mPlotW + 8).toFixed(1),
          y: y + 18,
          fill,
          "font-size": 11.5,
          "font-weight": 700,
          class: "tw-tabular",
        },
        formatMnav(r.mnav)
      )
    );
    g.appendChild(
      el(
        "text",
        {
          x: (leftW - 6).toFixed(1),
          y: y + 18,
          "text-anchor": "end",
          fill: PALETTE.inkMuted,
          "font-size": 9.8,
          class: "tw-tabular",
        },
        r.sub.split(" / ")[0]
      )
    );
    svg.appendChild(g);
  });

  // Vertical hairline separator between Panel A and Panel B
  svg.appendChild(
    el("line", { x1: leftW + 12, y1: 12, x2: leftW + 12, y2: H - 14, stroke: PALETTE.rule, "stroke-width": 1 })
  );

  // === RIGHT PANEL: Cross-Asset Corporate Treasury Drawdown (SOL vs ETH vs BTC) ===
  svg.appendChild(
    el("text", { x: rightX, y: 22, fill: PALETTE.ink, "font-family": "Georgia, serif", "font-size": 15, "font-weight": 700 }, "B. Corporate Treasury PnL: SOL vs ETH vs BTC")
  );
  svg.appendChild(
    el("text", { x: rightX, y: 39, fill: PALETTE.inkMuted, "font-size": 11 }, "Aggregate unrealized PnL across tracked public treasuries")
  );

  const assets = [
    {
      name: "Solana (SOL)",
      pnl: solAggPnlPct,
      meta: `${solUwCount}/${activeTracked.length} underwater · ${solCircDomPct.toFixed(2)}% circ. share`,
      color: solAggPnlPct < 0 ? PALETTE.crimson : PALETTE.emerald,
    },
    {
      name: "Ethereum (ETH)",
      pnl: ethPnlPct,
      meta: `${safeNum(ethBench.underwater_disclosed_companies, 16)}/${safeNum(ethBench.disclosed_companies, 16)} disclosed underwater · ${safeNum(ethBench.market_cap_dominance_pct, 6.66).toFixed(2)}% dom`,
      color: ethPnlPct < 0 ? PALETTE.amber : PALETTE.emerald,
    },
    {
      name: "Bitcoin (BTC)",
      pnl: btcPnlPct,
      meta: `${safeNum(btcBench.underwater_disclosed_companies, 81)}/${safeNum(btcBench.disclosed_companies, 90)} disclosed underwater · ${safeNum(btcBench.market_cap_dominance_pct, 6.11).toFixed(2)}% dom`,
      color: btcPnlPct < 0 ? PALETTE.slate : PALETTE.emerald,
    },
  ];

  // Zero-centered signed bar scale (-100% to +80% if SOL rallies above breakeven, else -90% to 0%)
  const hasPositive = assets.some((a) => a.pnl > 0);
  const minPnl = Math.min(-80, Math.floor((Math.min(...assets.map((a) => a.pnl), -70) - 10) / 10) * 10);
  const maxPnl = hasPositive ? Math.max(40, Math.ceil((Math.max(...assets.map((a) => a.pnl)) + 10) / 20) * 20) : 0;
  const pnlRange = Math.max(1, maxPnl - minPnl);
  const bPlotX = rightX;
  const bPlotW = rightW;
  const xPnl = (v) => bPlotX + clamp((v - minPnl) / pnlRange, 0, 1) * bPlotW;
  const zeroX = xPnl(0);

  const bTop = 64;
  const bStep = 74;

  // Zero baseline
  svg.appendChild(
    el("line", {
      x1: zeroX.toFixed(1),
      y1: bTop - 8,
      x2: zeroX.toFixed(1),
      y2: bTop + assets.length * bStep - 12,
      stroke: PALETTE.ink,
      "stroke-width": 1.4,
    })
  );
  svg.appendChild(
    el("text", { x: zeroX.toFixed(1), y: bTop + assets.length * bStep + 4, "text-anchor": hasPositive ? "middle" : "end", fill: PALETTE.ink, "font-size": 10.5, "font-weight": 700 }, "0% Breakeven")
  );
  svg.appendChild(
    el("text", { x: bPlotX, y: bTop + assets.length * bStep + 4, fill: PALETTE.inkMuted, "font-size": 10.5 }, `${minPnl}%`)
  );
  if (hasPositive) {
    svg.appendChild(
      el("text", { x: (bPlotX + bPlotW).toFixed(1), y: bTop + assets.length * bStep + 4, "text-anchor": "end", fill: PALETTE.inkMuted, "font-size": 10.5 }, `+${maxPnl}%`)
    );
  }

  assets.forEach((a, idx) => {
    const y = bTop + idx * bStep;
    const g = el("g");
    addTooltip(g, `${a.name}: ${formatPct(a.pnl)} aggregate PnL — ${a.meta}`);

    g.appendChild(
      el("text", { x: bPlotX, y: y + 10, fill: PALETTE.ink, "font-size": 12.5, "font-weight": 700 }, a.name)
    );
    g.appendChild(
      el(
        "text",
        {
          x: bPlotX + bPlotW,
          y: y + 10,
          "text-anchor": "end",
          fill: a.color,
          "font-size": 13,
          "font-weight": 700,
          class: "tw-tabular",
        },
        formatPct(a.pnl)
      )
    );

    // Track
    g.appendChild(
      el("rect", {
        x: bPlotX,
        y: y + 17,
        width: bPlotW,
        height: 18,
        rx: 2,
        fill: "#EFEAE1",
      })
    );

    const valX = xPnl(a.pnl);
    const barStart = Math.min(valX, zeroX);
    const barW = Math.max(4, Math.abs(valX - zeroX));
    g.appendChild(
      el("rect", {
        x: barStart.toFixed(1),
        y: y + 17,
        width: barW.toFixed(1),
        height: 18,
        rx: 2,
        fill: a.color,
      })
    );

    g.appendChild(
      el("text", { x: bPlotX, y: y + 50, fill: PALETTE.inkMuted, "font-size": 10.5 }, a.meta)
    );
    svg.appendChild(g);
  });

  // Editorial takeaway callout box inside Panel B
  const gapPts = Math.round((solAggPnlPct - btcPnlPct) * 10) / 10;
  const noteY = 304;
  svg.appendChild(
    el("rect", {
      x: rightX,
      y: noteY,
      width: rightW,
      height: 44,
      rx: 3,
      fill: PALETTE.wash,
      stroke: PALETTE.rule,
      "stroke-width": 1,
    })
  );
  svg.appendChild(
    el(
      "text",
      { x: rightX + 12, y: noteY + 18, fill: PALETTE.ink, "font-size": 11, "font-weight": 700 },
      gapPts < 0
        ? `SOL Treasuries Lag BTC by ${Math.abs(gapPts).toFixed(1)} pts`
        : `At This Scenario, SOL Leads BTC by +${gapPts.toFixed(1)} pts`
    )
  );
  svg.appendChild(
    el(
      "text",
      { x: rightX + 12, y: noteY + 34, fill: PALETTE.inkSecondary, "font-size": 10.5 },
      gapPts < 0
        ? `Late-cycle 2025-Q3 buying clustered corporate SOL cost at ${formatUsdPrice(solWeightedAvg, 0)}.`
        : "Higher SOL beta rapidly narrows the corporate treasury gap."
    )
  );

  container.appendChild(svg);
  return svg;
}
