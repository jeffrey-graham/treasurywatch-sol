#!/usr/bin/env python3
"""Harvest live CoinGecko Analyst Public Treasury holdings, dated purchase histories,
historical daily prices (730d), live Solana Mainnet staking economics, and public equity
market caps (Yahoo Finance) for TreasuryWatch Sol (`Long Tail: Analytics, Data & Media`).

Reads API key strictly from `~/.config/coingecko/analyst_api_key` (never printed or saved).
"""

from __future__ import annotations

import json
import math
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

KEY_PATH = Path.home() / ".config" / "coingecko" / "analyst_api_key"
BASE_URL = "https://pro-api.coingecko.com/api/v3"
SOLANA_RPC = "https://solana-rpc.publicnode.com"


def make_cg_client(api_key: str):
    calls = {"n": 0}

    def cg_get(path: str, params: dict[str, Any] | None = None) -> Any:
        url = BASE_URL + path
        if params:
            url += "?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(
            url,
            headers={
                "x-cg-pro-api-key": api_key,
                "Accept": "application/json",
                "User-Agent": "TreasuryWatchSol-Harvester/1.0",
            },
        )
        for attempt in range(3):
            try:
                calls["n"] += 1
                with urllib.request.urlopen(req, timeout=25) as r:
                    return json.loads(r.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                if e.code == 429 and attempt < 2:
                    time.sleep(2.0 * (attempt + 1))
                    continue
                raise
        raise RuntimeError(f"Failed GET {path}")

    return cg_get, calls


def solana_rpc(method: str, params: list[Any] | None = None) -> Any:
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or []}).encode()
    req = urllib.request.Request(
        SOLANA_RPC,
        data=payload,
        headers={"Content-Type": "application/json", "User-Agent": "TreasuryWatchSol-Harvester/1.0"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        doc = json.loads(r.read().decode("utf-8"))
        return doc.get("result")


def to_yahoo_ticker(cg_symbol: str) -> str | None:
    s = (cg_symbol or "").strip().upper()
    if not s:
        return None
    if s.endswith(".US"):
        return s[:-3]
    if s.endswith(".CN"):
        return s[:-3] + ".CN"
    if s.endswith(".NE"):
        return s[:-3] + ".NE"
    if s.endswith(".V") or s.endswith(".TO") or s.endswith(".T") or s.endswith(".L") or s.endswith(".HK"):
        return s
    return s


def parse_compact_usd(txt: str) -> float | None:
    import re
    s = (txt or "").strip().replace("$", "").replace(",", "")
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([TBMK])?$", s, re.I)
    if not m:
        return None
    val = float(m.group(1))
    mult = {"T": 1e12, "B": 1e9, "M": 1e6, "K": 1e3}.get((m.group(2) or "").upper(), 1.0)
    return val * mult


def fetch_stockanalysis_mcap(cg_symbol: str) -> dict[str, Any] | None:
    """Fetch public equity Market Cap (USD) from StockAnalysis for US-listed tickers."""
    import re
    s = (cg_symbol or "").strip().upper()
    if not s.endswith(".US"):
        return None
    ticker = s[:-3].lower()
    try:
        url = f"https://stockanalysis.com/stocks/{urllib.parse.quote(ticker)}/"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"})
        with urllib.request.urlopen(req, timeout=12) as r:
            html = r.read().decode("utf-8", errors="ignore")
        idx = html.find(">Market Cap<")
        if idx < 0:
            return None
        snip = re.sub(r"<[^>]+>", " | ", html[idx : idx + 300])
        parts = [p.strip() for p in snip.split("|") if p.strip()]
        # Expected: ['>Market Cap', '240.00M', '+1,590.2%', ...]
        for tok in parts[1:5]:
            mc = parse_compact_usd(tok)
            if mc is not None and mc > 10_000:
                return {"market_cap_usd": round(mc, 2), "market_cap_display": tok, "source": "stockanalysis.com"}
    except Exception:
        return None
    return None


def fetch_yahoo_market_cap(ticker: str, cg_symbol: str = "") -> dict[str, Any] | None:
    """Fetch public equity price (Yahoo Finance) + Market Cap USD (StockAnalysis for US tickers)."""
    if not ticker:
        return None
    out: dict[str, Any] = {}
    try:
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(ticker)}?range=5d&interval=1d"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64)"})
        with urllib.request.urlopen(req, timeout=12) as r:
            d = json.loads(r.read().decode("utf-8"))
        res = ((d.get("chart") or {}).get("result") or [None])[0]
        if res:
            meta = res.get("meta") or {}
            px = meta.get("regularMarketPrice")
            cur = meta.get("currency")
            if px is not None:
                out.update(
                    {
                        "yahoo_ticker": ticker,
                        "share_price": round(float(px), 4),
                        "currency": str(cur or "USD"),
                        "exchange": str(meta.get("exchangeName") or ""),
                        "fifty_two_week_high": meta.get("fiftyTwoWeekHigh"),
                        "fifty_two_week_low": meta.get("fiftyTwoWeekLow"),
                    }
                )
    except Exception:
        pass
    sa = fetch_stockanalysis_mcap(cg_symbol)
    if sa:
        out.update(sa)
    return out or None


def safe_float(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def nearest_daily_price(ts_ms: int, price_points: list[tuple[int, float]]) -> float | None:
    """Find historical CoinGecko daily price closest to UTC timestamp ts_ms (within <= 7 days)."""
    if not price_points or not ts_ms:
        return None
    best_p = None
    best_diff = 10**18
    for p_ts, px in price_points:
        diff = abs(p_ts - ts_ms)
        if diff < best_diff:
            best_diff = diff
            best_p = px
    if best_diff <= 7 * 86400 * 1000:
        return best_p
    return None


def main() -> None:
    api_key = KEY_PATH.read_text(encoding="utf-8").strip()
    cg_get, calls = make_cg_client(api_key)

    # 1. Live spot prices + 24h/7d/30d changes + 730-day historical daily prices for SOL, BTC, ETH
    print("[1/5] Fetching live prices & 730d daily history for SOL, BTC, ETH...", flush=True)
    spot = cg_get(
        "/simple/price",
        {
            "ids": "solana,bitcoin,ethereum",
            "vs_currencies": "usd",
            "include_market_cap": "true",
            "include_24hr_vol": "true",
            "include_24hr_change": "true",
            "include_last_updated_at": "true",
        },
    )
    history: dict[str, list[tuple[int, float]]] = {}
    vol_stats: dict[str, dict[str, Any]] = {}
    for cid in ("solana", "bitcoin", "ethereum"):
        mc = cg_get(f"/coins/{cid}/market_chart", {"vs_currency": "usd", "days": "730", "interval": "daily"})
        pts = [(int(t), float(p)) for t, p in (mc.get("prices") or []) if p and p > 0]
        pts.sort(key=lambda x: x[0])
        history[cid] = pts
        # Compute realized 365-day daily log-returns & volatility + 52w high/low
        recent = pts[-366:] if len(pts) >= 366 else pts
        rets = [math.log(recent[i][1] / recent[i - 1][1]) for i in range(1, len(recent)) if recent[i - 1][1] > 0]
        mean_r = sum(rets) / max(1, len(rets))
        var_r = sum((r - mean_r) ** 2 for r in rets) / max(1, len(rets) - 1)
        ann_vol = math.sqrt(var_r * 365.0)
        hi_365 = max(p for _, p in recent)
        lo_365 = min(p for _, p in recent)
        cur_p = safe_float((spot.get(cid) or {}).get("usd"), recent[-1][1])
        vol_stats[cid] = {
            "spot_usd": round(cur_p, 4),
            "market_cap_usd": round(safe_float((spot.get(cid) or {}).get("usd_market_cap"), 0.0), 2),
            "change_24h_pct": round(safe_float((spot.get(cid) or {}).get("usd_24h_change"), 0.0), 3),
            "high_365d_usd": round(hi_365, 4),
            "low_365d_usd": round(lo_365, 4),
            "drawdown_from_365d_high_pct": round((cur_p / hi_365 - 1.0) * 100.0, 2) if hi_365 > 0 else 0.0,
            "annualized_vol_365d": round(ann_vol, 4),
            "daily_log_returns_365d": [round(r, 6) for r in rets],
            "daily_series_180d": [[t, round(p, 4)] for t, p in pts[-180:]],
        }

    # 2. Fetch Public Treasury summaries for SOL, BTC, ETH
    print("[2/5] Fetching public treasury summaries (SOL, BTC, ETH)...", flush=True)
    sol_tr = cg_get("/companies/public_treasury/solana")
    btc_tr = cg_get("/companies/public_treasury/bitcoin")
    eth_tr = cg_get("/companies/public_treasury/ethereum")

    # 3. Fetch full entities/list (paginated) to map every SOL treasury company -> exact entity_id!
    print("[3/5] Fetching entity directory & full dated transaction histories for all 24 SOL companies...", flush=True)
    entities: list[dict[str, Any]] = []
    for page in (1, 2, 3):
        batch = cg_get("/entities/list", {"entity_type": "company", "per_page": "250", "page": str(page)})
        if not batch:
            break
        entities.extend(batch)
        if len(batch) < 250:
            break

    ent_by_symbol = {(e.get("symbol") or "").strip().upper(): e for e in entities if e.get("symbol")}
    ent_by_name = {(e.get("name") or "").strip().lower(): e for e in entities if e.get("name")}

    sol_spot = vol_stats["solana"]["spot_usd"]
    sol_companies_out: list[dict[str, Any]] = []
    all_sol_txs_timeline: list[dict[str, Any]] = []

    for c in sol_tr.get("companies") or []:
        sym = str(c.get("symbol") or "").strip()
        name = str(c.get("name") or "").strip()
        country = str(c.get("country") or "").strip()
        holdings = safe_float(c.get("total_holdings"), 0.0)
        disclosed_entry = safe_float(c.get("total_entry_value_usd"), 0.0)
        current_val = safe_float(c.get("total_current_value_usd"), holdings * sol_spot)
        pct_supply = safe_float(c.get("percentage_of_total_supply"), 0.0)

        ent = ent_by_symbol.get(sym.upper()) or ent_by_name.get(name.lower())
        entity_id = ent.get("id") if ent else None
        figi = ent.get("figi") if ent else None

        txs_clean: list[dict[str, Any]] = []
        if entity_id:
            try:
                th = cg_get(f"/public_treasury/{entity_id}/transaction_history")
                raw_txs = [t for t in (th.get("transactions") or []) if (t.get("coin_id") or "") == "solana"]
                # Sort chronological oldest -> newest for exact weighted-average cost reconstruction!
                raw_txs.sort(key=lambda x: int(x.get("date") or 0))
                for tx in raw_txs:
                    ts = int(tx.get("date") or 0)
                    chg = safe_float(tx.get("holding_net_change"), 0.0)
                    bal = safe_float(tx.get("holding_balance"), 0.0)
                    tx_val = safe_float(tx.get("transaction_value_usd"), 0.0)
                    tx_avg = safe_float(tx.get("average_entry_value_usd"), 0.0)
                    hist_px = nearest_daily_price(ts, history["solana"])
                    implied_px = tx_avg if tx_avg > 0 else (tx_val / abs(chg) if (tx_val > 0 and abs(chg) > 0) else (hist_px or sol_spot))
                    implied_val = tx_val if tx_val > 0 else abs(chg) * implied_px
                    iso_d = datetime.fromtimestamp(ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d") if ts > 0 else ""
                    rec = {
                        "date_ms": ts,
                        "date_iso": iso_d,
                        "type": str(tx.get("type") or ("buy" if chg >= 0 else "sell")),
                        "holding_net_change": round(chg, 4),
                        "holding_balance": round(bal, 4),
                        "disclosed_value_usd": round(tx_val, 2),
                        "implied_unit_price_usd": round(implied_px, 2),
                        "implied_value_usd": round(implied_val, 2),
                        "price_source": "disclosed" if (tx_avg > 0 or tx_val > 0) else "coingecko_daily_close",
                        "source_url": str(tx.get("source_url") or ""),
                    }
                    txs_clean.append(rec)
                    all_sol_txs_timeline.append({"company": name, "symbol": sym, **rec})
                time.sleep(0.06)
            except Exception as exc:
                print(f"  [warn] tx history failed for {entity_id}: {exc}")

        # Reconstruct weighted-average cost basis across chronological buys/sells!
        rec_qty = 0.0
        rec_cost = 0.0
        for tx in txs_clean:
            chg = tx["holding_net_change"]
            if chg > 0:
                rec_qty += chg
                rec_cost += tx["implied_value_usd"]
            elif chg < 0 and rec_qty > 0:
                sold = min(abs(chg), rec_qty)
                avg_so_far = rec_cost / rec_qty
                rec_qty -= sold
                rec_cost -= sold * avg_so_far
        reconstructed_avg = (rec_cost / rec_qty) if rec_qty > 0 else 0.0
        reconstructed_total_cost = reconstructed_avg * holdings if reconstructed_avg > 0 else 0.0

        # Choose exact basis: Disclosed first (official CoinGecko figure), else Reconstructed from dated filings!
        if disclosed_entry > 0 and holdings > 0:
            basis_mode = "disclosed"
            eff_cost_usd = disclosed_entry
            eff_avg_sol = disclosed_entry / holdings
        elif reconstructed_total_cost > 0 and holdings > 0:
            basis_mode = "reconstructed"
            eff_cost_usd = reconstructed_total_cost
            eff_avg_sol = reconstructed_avg
        else:
            basis_mode = "undisclosed"
            eff_cost_usd = 0.0
            eff_avg_sol = 0.0

        unrealized_pnl = (current_val - eff_cost_usd) if eff_cost_usd > 0 else None
        unrealized_pct = ((current_val / eff_cost_usd - 1.0) * 100.0) if eff_cost_usd > 0 else None
        rally_to_breakeven_pct = ((eff_avg_sol / sol_spot - 1.0) * 100.0) if (eff_avg_sol > 0 and sol_spot > 0) else None
        cushion_above_cost_pct = ((1.0 - eff_avg_sol / sol_spot) * 100.0) if (eff_avg_sol > 0 and sol_spot > 0) else None

        # Equity quote & live Market Cap -> exact mNAV (Equity Market Cap / SOL Treasury Value)
        ytick = to_yahoo_ticker(sym)
        eq_quote = fetch_yahoo_market_cap(ytick, cg_symbol=sym) if ytick else None
        mcap_usd = (eq_quote or {}).get("market_cap_usd")
        mnav = round(mcap_usd / current_val, 3) if (mcap_usd and current_val > 0) else None
        cohort = (
            "Exited (0 SOL)"
            if holdings <= 0
            else (
                "Pure-Play DAT"
                if (mnav is not None and mnav <= 2.5)
                else ("Operating Crypto Firm" if (mnav is not None and mnav > 2.5) else "Global Public Holder")
            )
        )

        sol_companies_out.append(
            {
                "entity_id": entity_id,
                "name": name,
                "symbol": sym,
                "country": country,
                "figi": figi,
                "cohort": cohort,
                "holdings_sol": round(holdings, 2),
                "percentage_of_total_supply": round(pct_supply, 4),
                "current_value_usd": round(current_val, 2),
                "disclosed_entry_value_usd": round(disclosed_entry, 2),
                "reconstructed_entry_value_usd": round(reconstructed_total_cost, 2),
                "effective_cost_basis_usd": round(eff_cost_usd, 2),
                "effective_avg_cost_per_sol": round(eff_avg_sol, 2),
                "basis_mode": basis_mode,
                "unrealized_pnl_usd": round(unrealized_pnl, 2) if unrealized_pnl is not None else None,
                "unrealized_pnl_pct": round(unrealized_pct, 2) if unrealized_pct is not None else None,
                "rally_to_breakeven_pct": round(rally_to_breakeven_pct, 2) if rally_to_breakeven_pct is not None else None,
                "cushion_above_cost_pct": round(cushion_above_cost_pct, 2) if cushion_above_cost_pct is not None else None,
                "mnav_ratio": mnav,
                "market_cap_usd": mcap_usd,
                "tx_count": len(txs_clean),
                "first_buy_date": txs_clean[0]["date_iso"] if txs_clean else None,
                "last_tx_date": txs_clean[-1]["date_iso"] if txs_clean else None,
                "equity_quote": eq_quote,
                "transactions": txs_clean,
            }
        )

    # 4. Cross-asset BTC & ETH top corporate treasuries summary for contrast!
    print("[4/5] Computing BTC & ETH corporate treasury benchmarks...", flush=True)
    def summarize_asset_treasury(tr_doc: dict[str, Any], spot_p: float, top_n: int = 12) -> dict[str, Any]:
        comps = tr_doc.get("companies") or []
        disclosed_cost = 0.0
        disclosed_val = 0.0
        underwater_cnt = 0
        disclosed_cnt = 0
        top_list = []
        for c in comps:
            h = safe_float(c.get("total_holdings"), 0.0)
            ev = safe_float(c.get("total_entry_value_usd"), 0.0)
            cv = safe_float(c.get("total_current_value_usd"), h * spot_p)
            if ev > 0:
                disclosed_cnt += 1
                disclosed_cost += ev
                disclosed_val += cv
                if cv < ev:
                    underwater_cnt += 1
            if len(top_list) < top_n:
                avg_c = (ev / h) if (ev > 0 and h > 0) else 0.0
                top_list.append(
                    {
                        "name": str(c.get("name") or ""),
                        "symbol": str(c.get("symbol") or ""),
                        "country": str(c.get("country") or ""),
                        "holdings": round(h, 2),
                        "entry_value_usd": round(ev, 2),
                        "current_value_usd": round(cv, 2),
                        "avg_cost_usd": round(avg_c, 2),
                        "pnl_pct": round((cv / ev - 1.0) * 100.0, 2) if ev > 0 else None,
                    }
                )
        return {
            "total_companies": len(comps),
            "total_holdings": round(safe_float(tr_doc.get("total_holdings"), 0.0), 2),
            "total_value_usd": round(safe_float(tr_doc.get("total_value_usd"), 0.0), 2),
            "market_cap_dominance_pct": round(safe_float(tr_doc.get("market_cap_dominance"), 0.0), 3),
            "disclosed_companies": disclosed_cnt,
            "underwater_disclosed_companies": underwater_cnt,
            "disclosed_aggregate_cost_usd": round(disclosed_cost, 2),
            "disclosed_aggregate_value_usd": round(disclosed_val, 2),
            "disclosed_aggregate_pnl_pct": round((disclosed_val / disclosed_cost - 1.0) * 100.0, 2) if disclosed_cost > 0 else None,
            "top_companies": top_list,
        }

    # 5. Live Solana Mainnet RPC staking/inflation economics + CoinGecko supply!
    print("[5/5] Querying live Solana Mainnet RPC staking & inflation economics...", flush=True)
    epoch_info = solana_rpc("getEpochInfo") or {}
    inflation = solana_rpc("getInflationRate") or {}
    sol_coin = cg_get("/coins/solana", {"localization": "false", "tickers": "false", "market_data": "true", "community_data": "false", "developer_data": "false"})
    md = sol_coin.get("market_data") or {}
    total_supply_sol = safe_float(md.get("total_supply"), 0.0)
    circ_supply_sol = safe_float(md.get("circulating_supply"), 0.0)
    active_stake_sol = 0.0
    for rpc_url in (SOLANA_RPC, "https://api.mainnet-beta.solana.com"):
        try:
            payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "getVoteAccounts", "params": []}).encode()
            req = urllib.request.Request(rpc_url, data=payload, headers={"Content-Type": "application/json", "User-Agent": "TreasuryWatchSol/1.0"}, method="POST")
            with urllib.request.urlopen(req, timeout=15) as r:
                va_res = (json.loads(r.read().decode("utf-8")) or {}).get("result") or {}
            st = sum(int(v.get("activatedStake") or 0) for v in (va_res.get("current") or [])) / 1e9
            if st > 0:
                active_stake_sol = st
                break
        except Exception:
            continue
    validator_inflation = safe_float(inflation.get("validator"), 0.04)
    staked_ratio = (active_stake_sol / total_supply_sol) if (active_stake_sol > 0 and total_supply_sol > 0) else 0.65
    # Gross native staking APY = validator inflation / staked share of total supply
    native_staking_apy = (validator_inflation / staked_ratio) if staked_ratio > 0 else 0.06

    mainnet_staking = {
        "rpc_endpoint": SOLANA_RPC,
        "epoch": epoch_info.get("epoch"),
        "absolute_slot": epoch_info.get("absoluteSlot"),
        "total_supply_sol": round(total_supply_sol, 2),
        "circulating_supply_sol": round(circ_supply_sol, 2),
        "active_stake_sol": round(active_stake_sol, 2) if active_stake_sol > 0 else None,
        "staked_ratio_pct": round(staked_ratio * 100.0, 2),
        "staked_ratio_source": "live_getVoteAccounts" if active_stake_sol > 0 else "solana_historical_65pct_fallback",
        "validator_inflation_pct": round(validator_inflation * 100.0, 3),
        "estimated_native_staking_apy_pct": round(native_staking_apy * 100.0, 2),
        "corporate_share_of_circulating_pct": round((safe_float(sol_tr.get("total_holdings"), 0.0) / circ_supply_sol * 100.0), 3) if circ_supply_sol > 0 else 0.0,
    }

    # Aggregate SOL corporate statistics
    sol_tracked = [c for c in sol_companies_out if c["effective_cost_basis_usd"] > 0]
    sol_tot_cost = sum(c["effective_cost_basis_usd"] for c in sol_tracked)
    sol_tot_val = sum(c["current_value_usd"] for c in sol_tracked)
    sol_tot_pnl = sol_tot_val - sol_tot_cost
    sol_uw = sum(1 for c in sol_tracked if c["current_value_usd"] < c["effective_cost_basis_usd"])
    sol_disclosed_cnt = sum(1 for c in sol_tracked if c["basis_mode"] == "disclosed")
    sol_recon_cnt = sum(1 for c in sol_tracked if c["basis_mode"] == "reconstructed")

    dataset = {
        "schema_version": "treasurywatch-sol/v1",
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "CoinGecko Analyst API (pro-api.coingecko.com/api/v3) + Solana Mainnet RPC",
        "api_calls_used": calls["n"],
        "market_stats": vol_stats,
        "mainnet_staking": mainnet_staking,
        "solana_summary": {
            "total_companies": len(sol_companies_out),
            "total_holdings_sol": round(safe_float(sol_tr.get("total_holdings"), 0.0), 2),
            "total_value_usd": round(safe_float(sol_tr.get("total_value_usd"), 0.0), 2),
            "market_cap_dominance_pct": round(safe_float(sol_tr.get("market_cap_dominance"), 0.0), 3),
            "tracked_basis_companies": len(sol_tracked),
            "disclosed_basis_companies": sol_disclosed_cnt,
            "reconstructed_basis_companies": sol_recon_cnt,
            "underwater_companies": sol_uw,
            "aggregate_cost_basis_usd": round(sol_tot_cost, 2),
            "aggregate_tracked_value_usd": round(sol_tot_val, 2),
            "aggregate_unrealized_pnl_usd": round(sol_tot_pnl, 2),
            "aggregate_unrealized_pnl_pct": round((sol_tot_pnl / sol_tot_cost * 100.0), 2) if sol_tot_cost > 0 else 0.0,
            "weighted_avg_entry_per_sol": round(sol_tot_cost / sum(c["holdings_sol"] for c in sol_tracked), 2) if sol_tracked else 0.0,
            "total_transactions_harvested": len(all_sol_txs_timeline),
        },
        "solana_companies": sol_companies_out,
        "cross_asset_benchmarks": {
            "bitcoin": summarize_asset_treasury(btc_tr, vol_stats["bitcoin"]["spot_usd"]),
            "ethereum": summarize_asset_treasury(eth_tr, vol_stats["ethereum"]["spot_usd"]),
        },
    }

    out_path = Path("sol-trading-lab/long-tail-analytics/data/treasury_dataset.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(dataset, indent=2) + "\n", encoding="utf-8")
    print(f"\nSAVED {out_path} ({out_path.stat().st_size / 1024:.1f} KB, {calls['n']} CoinGecko calls!)", flush=True)
    print(f"SOL SUMMARY: {json.dumps(dataset['solana_summary'], indent=2)}")
    print(f"STAKING: {json.dumps(mainnet_staking, indent=2)}")
    print(f"BTC BENCHMARK: underwater={dataset['cross_asset_benchmarks']['bitcoin']['underwater_disclosed_companies']}/{dataset['cross_asset_benchmarks']['bitcoin']['disclosed_companies']} agg_pnl={dataset['cross_asset_benchmarks']['bitcoin']['disclosed_aggregate_pnl_pct']}%")
    print(f"ETH BENCHMARK: underwater={dataset['cross_asset_benchmarks']['ethereum']['underwater_disclosed_companies']}/{dataset['cross_asset_benchmarks']['ethereum']['disclosed_companies']} agg_pnl={dataset['cross_asset_benchmarks']['ethereum']['disclosed_aggregate_pnl_pct']}%")


if __name__ == "__main__":
    main()
