# TreasuryWatch Sol

**The `$1.05B` Corporate Solana Treasury Stress Test & Live Embeddable Data Observatory**

- **Live Interactive Observatory (GitHub Pages):** https://jeffrey-graham.github.io/treasurywatch-sol/
- **Live Embeddable Writer Widgets:** [Breakeven Ladder](https://jeffrey-graham.github.io/treasurywatch-sol/?embed=ladder) · [Stress KPI Card](https://jeffrey-graham.github.io/treasurywatch-sol/?embed=card) · [Pure-Play mNAV & Cross-Asset](https://jeffrey-graham.github.io/treasurywatch-sol/?embed=mnav)
- **Track:** CoinGecko × Superteam `Long Tail` — **Analytics, Data & Media**

An independent, zero-dependency editorial data observatory auditing all **24 public Solana treasury companies** (`22` active + `2` exited) across **148 dated SEC/wire filings**, live pure-play equity **mNAV discounts**, **Solana Mainnet RPC staking economics**, and **stationary 5-day block-bootstrap recovery odds**.

## Screenshots

| Editorial Observatory & Interactive SOL Stress-Test Slider | 148-Filing Accumulation Wave & Pure-Play DAT mNAV Inversion |
| --- | --- |
| ![TreasuryWatch Sol Hero & KPIs](docs/screenshots/desktop-1440x900.png) | ![148 Corporate Filings & mNAV Inversion](docs/screenshots/desktop-charts-2-3.png) |

| Filing Provenance Inspector & 8-Company Validation (`1.22%` Error) | Embeddable Breakeven Ladder & Share Toolkit |
| --- | --- |
| ![FWDI Filing Provenance & Out-of-Sample Validation](docs/screenshots/desktop-inspector-validation.png) | ![Embed & Share Writer Toolkit](docs/screenshots/desktop-share-modal.png) |

---

## Key Editorial Findings (Snapshot: `2026-12-05T01:41:10Z`, SOL `$55.94`, Epoch `1105`)

1. **100% of Active Corporate SOL Treasuries Are Underwater (`22 / 22`):**
   Public companies hold **18.82M SOL** (`3.17%` of circulating supply), worth **$1.052B** against **$3.467B** in verified cost basis — an unrealized drawdown of **-$2.415B (-69.66%)**. The corporate weighted-average entry cost stands at **$184.21/SOL** (`+229.3%` rally required to break even).
2. **Late-Cycle Buying Wave (`77.3%` Bought at `>= $150/SOL`):**
   Across **148 dated filings**, **16.90M SOL** (`77.3%` of gross corporate purchases) was accumulated at `$150/SOL` or higher, with **15.10M SOL (`69.1%`)** concentrated in **2025-Q3** alone.
3. **The Equity Double Discount (`0.50×` Pure-Play US DAT mNAV):**
   The **7 pure-play US SOL Digital Asset Treasuries** (`FWDI.US`, `DFDV.US`, `UPXI.US`, `HSDT.US`, `YDKG.US`, `KIDZ.US`, `LGHL.US`) hold **$916.6M** of SOL at `$55.94` yet trade at **$456.9M** combined equity market cap (`0.06×–0.78×` individual mNAV range; `0.50×` aggregate).
4. **Native Staking Is a Cushion, Not a Rescue (`22.8` Years to Breakeven):**
   At live Solana Mainnet RPC native staking yield (**`5.36%` APY**, `3.527%` validator inflation / `65.77%` active staked ratio), compounding staking rewards alone at flat `$55.94` spot would take **22.8 years** to recover the `$184.21` cohort average cost basis (`ln(avg_cost / spot) / ln(1 + apy)`).
5. **Solana Bleeds Hardest Across Major Corporate Crypto Treasuries:**
   Aggregate corporate unrealized PnL: **SOL `-69.6%`** (`22/22` underwater) vs **ETH `-49.9%`** (`16/16` disclosed underwater) vs **BTC `-42.1%`** (`81/90` disclosed underwater).
6. **Two Exited Case Studies:**
   - **SkyAI Inc (`SKYA.US`, formerly Sharps Technology):** Bought `2.08M SOL` (`$403.1M`, `~$194/SOL`) and exited completely on `2026-10-19` at `~$104/SOL` (`~$216.1M` implied) — realizing an estimated `~$187M` loss while avoiding the subsequent drop to `$55.94`.
   - **Remixpoint (`3825.T`, Japan):** Bought `13,920 SOL` at `$80.97` (`2026-08-14`) and exited completely at `$104.09` (`2026-09-02`) for the sole realized corporate gain (`+$321.8K`, `+28.5%`).

---

## Out-of-Sample Cost-Basis Validation (`1.22%` Median Error)

Eight active SOL treasuries report an official entry cost directly on CoinGecko; fourteen do not. We reconstruct weighted-average cost chronologically from dated SEC EDGAR / BusinessWire filings matched against CoinGecko historical daily closes, then validate our reconstruction algorithm out-of-sample against all **8 disclosed companies**:

- **Sample size:** `8` disclosed active companies (`$936.0M` aggregate disclosed cost)
- **Exact matches (`< 0.05%` error):** `4 / 8` (`BTGO.US`, `3664.T`, `TORR.V`, `8267.HK`)
- **Median absolute error:** **`1.22%`**
- **Value-weighted absolute error:** **`4.77%`**

---

## Features & Architecture (Zero External Dependencies)

Pure **Node 22 ESM + Browser ES Modules** with strict DOM-API rendering (`0` `.innerHTML`, `0` third-party runtime packages):

- **`docs/lib/risk_engine.mjs`** — Shared isomorphic risk & editorial engine (`computeValidationMetrics`, `evaluateCompanyAtSolPrice`, `evaluatePortfolioAtSolPrice`, `runBootstrapRecovery`, `generateWeeklyEditorialNote`, `generateXThread`, `buildShareCardSvg`).
- **`docs/lib/charts_svg.mjs`** — Zero-dep vector SVG renderer (`document.createElementNS`):
  - Interactive **Breakeven Ladder** (`$109 → $233`) with draggable vertical SOL scenario line
  - **148-Filing Accumulation Wave** overlaid on CoinGecko SOL price history (`Full Wave` / `Last 180d` toggle)
  - **Pure-Play DAT mNAV vs `1.00×` Parity** + **SOL / ETH / BTC Cross-Asset Drawdown**
- **`docs/index.html`, `docs/styles.css`, `docs/app.js`** — Financial-Times warm editorial paper observatory with instant-paint snapshot boot, guarded `localhost` Mode 2 live upgrade, in-browser **Solana Mainnet RPC** (`getEpochInfo` + `getInflationRate`) verifier, searchable 24-company ledger with expandable SEC filing provenance links, and **Embed & Share Toolkit** (`1200×630` SVG card download, `<iframe>` embeds, Substack weekly note, and 6-post X thread).
- **`server.mjs`** — Pure Node 22 HTTP server (default port `3090`) serving `docs/`, `GET /api/status`, `GET /api/dataset` (60s cached live CoinGecko Analyst refresh via `COINGECKO_API_KEY` or `~/.config/coingecko/analyst_api_key`, graceful fallback to bundled snapshot), and `GET /api/share-card.svg?sol=<price>&apy=<apy>`.
- **`scripts/harvest_treasury_data.py`** — Reproducible harvester for CoinGecko Analyst API + Solana Mainnet RPC + StockAnalysis market caps.

### Embeddable Writer Widgets

Append `?embed=` to the hosted URL to drop live borderless charts into Substack, blogs, or research portals:

- `?embed=ladder` — Interactive Corporate SOL Breakeven Ladder
- `?embed=card` — Executive 4-KPI Stress-Test Summary Card
- `?embed=mnav` — Pure-Play US DAT mNAV & Cross-Asset Drawdown
- Optional `&sol=120` query parameter pre-loads any scenario price (`$20–$300`).

---

## Local Run & Verification

```bash
# Start local Node 22 server (http://127.0.0.1:3090/)
npm start

# Run full automated test suite (math, HTTP, security scan, headless Chrome E2E)
NODE_OPTIONS=--max-old-space-size=1024 npm test
```

## License

MIT — see [`LICENSE`](./LICENSE).
