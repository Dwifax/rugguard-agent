# 🛡️ RugGuard Agent

Autonomous Solana token safety auditor — paste any Solana token address and get a cited safety verdict (**SAFE / CAUTION / AVOID**, 0–100), built from live CoinGecko onchain data and verified against the chain itself.

Built for the **Long Tail Hackathon** (CoinGecko API × Superteam Earn), **AI Agents track**. Submissions close 15 Dec 2026, 23:59 UTC.

## What it does

- **`/audit <mint>`** (Telegram bot [@RugGuardssBot](https://t.me/RugGuardssBot), or paste a mint address directly): full safety audit — mint/freeze authority state, GT Score, holder concentration (top-10 share), holder count, liquidity depth, 24h volume, pool age, 24h price action, top-trader stance, **LP burn %** — plus **onchain RPC verification** of the authorities (CoinGecko says it, the chain confirms it).
- **`/scan <wallet>`**: audits the wallet's most valuable holdings and ranks them **riskiest first** (lowest score first), with the top red flags per token. Unpriced holdings are counted, not scored — there is no price or pool data to score them on.
- **Web audit page**: same audit + wallet scan in the browser — live at [rugguard-agent-six.vercel.app](https://rugguard-agent-six.vercel.app/) (deploy notes below).
- **Watchdog**: hourly re-audit of `watchlist.json` (GitHub Actions) with Telegram alerts on authority flips, score drops ≥20, top-10 jumps ≥15pts, or liquidity drops ≥30%. First sight records a silent baseline; at most one alert per token per 6h.
- Every number in a verdict is traced to the endpoint that produced it. Scores are RugGuard's own deterministic computation, **not** CoinGecko fields.

No funds are ever moved. No trades. Read-only audits.

## Screenshots (live data, 14 Dec 2026)

| Web audit — BONK, SAFE 75/100 | Web audit — USDC, CAUTION 56/100 (live authorities) |
|---|---|
| ![Web audit BONK](docs/screenshots/web-audit-bonk.png) | ![Web audit USDC](docs/screenshots/web-audit-usdc-caution.png) |

| Wallet scan — riskiest first | Bot verdict format (@RugGuardssBot) |
|---|---|
| ![Wallet scan](docs/screenshots/web-scan-wallet.png) | ![Bot audit BONK](docs/screenshots/bot-audit-bonk.png) |

## How CoinGecko API is used

CoinGecko is the core data layer — the audit cannot run without it. Base URL `https://pro-api.coingecko.com/api/v3` with an Analyst-plan key (`x-cg-pro-api-key` header). Endpoints used:

| Need | Endpoint |
|---|---|
| Token name, GT Score, mint/freeze authority, holder distribution | `GET /onchain/networks/solana/tokens/{mint}/info` |
| Price, FDV, top pools, liquidity, volume, pool age | `GET /onchain/networks/solana/tokens/{mint}?include=top_pools` |
| Live price | `GET /onchain/simple/networks/solana/token_price/{mint}` |
| Top holders (top-10 share, burn-address share) | `GET /onchain/networks/solana/tokens/{mint}/top_holders` |
| Top-trader stance | `GET /onchain/networks/solana/tokens/{mint}/top_traders` |
| Pool candles | `GET /onchain/networks/solana/pools/{pool}/ohlcv/day` |
| Wallet holdings | `GET /onchain/wallets/{wallet}/balances?networks=solana` |

Known coverage gap (verified live): `top_traders` only covers tokens created after 1 Sep 2023 — older tokens return 404 and the audit says so instead of guessing.

## How Solana is used

- All audited assets are Solana SPL tokens, addressed by mint.
- **Onchain verification:** the bot reads the mint account directly via Solana RPC (`getAccountInfo`) and parses the SPL Token mint layout to confirm mint/freeze authority live state, independent of any API.
- **LP burn check (Raydium AMM v4 pools):** the pool account is parsed onchain (baseMint @400, quoteMint @432, lpMint @464 — verified live on WIF's top pool) and the incinerator's share of the LP supply is read via `getTokenAccountsByOwner` + `getTokenSupply`. Displayed only, never scored: a 0% burn is normal for established pools (LP may be locked in a locker instead). Pools that aren't Raydium AMM (Meteora DLMM, PumpSwap, Orca Whirlpool, Raydium CPMM) report LP burn as n/a. `getTokenLargestAccounts` is unusable on free RPCs (persistent 429), so top-LP-holder share is not reported.
- Wallet scans read Solana holdings via CoinGecko's onchain wallet endpoints (`networks=solana`).

## Setup

```bash
git clone https://github.com/Dwifax/rugguard-agent
cd rugguard-agent
npm install
cp .env.example .env   # fill in COINGECKO_API_KEY + TELEGRAM_BOT_TOKEN
npm run build
npm start              # starts the Telegram bot (long polling)
```

Dev / test the audit without Telegram:

```bash
npx tsx src/cli.ts audit DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
npx tsx src/cli.ts scan 9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM
```

## Deploy the web page

`index.html` + `api/audit.ts` + `api/scan.ts` form the web app (same engine as the bot; the API key stays server-side in a serverless function). Deploy with the Vercel CLI from this directory:

```bash
vercel env add COINGECKO_API_KEY production   # paste the Analyst key when prompted
vercel --prod
```

## Watchdog

`.github/workflows/watchdog.yml` runs `src/watchdog.ts` hourly against `watchlist.json` and commits `watchdog-state.json` back. Required repo secrets: `COINGECKO_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALERT_CHAT_ID`. To find your Telegram chat id, message [@userinfobot](https://t.me/userinfobot) and copy the `Id`, then:

```bash
gh secret set TELEGRAM_ALERT_CHAT_ID --repo Dwifax/rugguard-agent
```

Run it locally first (records the baseline, sends no alerts on first sight):

```bash
npx tsx src/watchdog.ts            # baseline + checks
npx tsx src/watchdog.ts --dry-run  # print alerts instead of sending
```

## Scoring (v1, deterministic)

| Component | Max |
|---|---|
| Authorities revoked (mint + freeze) | 25 |
| GT Score | 20 |
| Holder distribution (top-10 share) | 15 |
| Holder count | 10 |
| Liquidity depth | 10 |
| 24h volume | 5 |
| Pool age | 5 |
| 24h price action | 5 |

Bands: **≥70 SAFE · 45–69 CAUTION · <45 AVOID**. Red flags (live mint authority, top-10 >70%, tiny liquidity, fresh pool, 24h crash) are listed explicitly in the verdict.

## Attribution

Market data by [CoinGecko API](https://www.coingecko.com/en/api). Scores and verdicts are RugGuard's own computation. Not financial advice — DYOR.

## Roadmap

- [x] Core audit (`/audit`) + wallet scan (`/scan`, riskiest first)
- [x] LP burn check (Raydium AMM) + onchain RPC authority verification
- [x] Watchdog monitoring (watchlist + alerts on authority change / holder dump / liquidity drop)
- [x] Web audit page (live: https://rugguard-agent-six.vercel.app/)
- [ ] "Why did it move?" forensic briefs
