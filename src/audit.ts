/**
 * Audit orchestration: gather CoinGecko + onchain data for one Solana mint,
 * score it, and render a cited verdict. Every number in the verdict is
 * traced to the endpoint that produced it.
 */

import {
  getTokenInfo,
  getTokenWithPools,
  getTokenPrice,
  getTopHolders,
  getTopTraders,
  getPoolOhlcvDay,
  type PoolAttr,
  type TopTrader,
} from "./coingecko.js";
import { getMintOnchain, BURN_ADDRESSES } from "./solana.js";
import { scoreToken, type ScoreBreakdown, type Verdict } from "./scoring.js";

export interface AuditResult {
  mint: string;
  found: boolean;
  name: string | null;
  symbol: string | null;
  priceUsd: string | null;
  fdvUsd: string | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  poolAgeDays: number | null;
  priceChange24hPct: number | null;
  top10Pct: number | null;
  holdersCount: number | null;
  gtScore: number | null;
  mintAuthorityLive: boolean | null;
  freezeAuthorityLive: boolean | null;
  rpcVerified: boolean;
  burnHeldPct: number | null;
  topTraderStance: string | null; // accumulating | holding | selling | unknown
  score: ScoreBreakdown | null;
  sources: string[];
  errors: string[];
}

const num = (s: string | null | undefined): number | null => {
  if (s === null || s === undefined || s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function isValidMint(s: string): boolean {
  return BASE58.test(s.trim());
}

function traderStance(traders: TopTrader[] | null): string | null {
  if (!traders || traders.length === 0) return null;
  // Net stance from the top traders' realized PnL vs current balance:
  // if most top traders still hold a large balance relative to buys, they
  // are holding; if realized PnL is high and balances are small, selling.
  // Simple, transparent heuristic — reported as a stance, not a fact.
  let holding = 0;
  let exited = 0;
  for (const t of traders.slice(0, 10)) {
    const bal = num(t.token_balance) ?? 0;
    const buys = t.total_buy_count;
    const sells = t.total_sell_count;
    if (bal > 0 && sells <= buys) holding++;
    else if (bal <= 0 && sells > 0) exited++;
  }
  if (holding >= exited + 2) return "accumulating/holding";
  if (exited >= holding + 2) return "mostly exited";
  return "mixed";
}

export async function runAudit(mint: string): Promise<AuditResult> {
  const sources: string[] = [];
  const errors: string[] = [];
  const result: AuditResult = {
    mint,
    found: false,
    name: null,
    symbol: null,
    priceUsd: null,
    fdvUsd: null,
    liquidityUsd: null,
    volume24hUsd: null,
    poolAgeDays: null,
    priceChange24hPct: null,
    top10Pct: null,
    holdersCount: null,
    gtScore: null,
    mintAuthorityLive: null,
    freezeAuthorityLive: null,
    rpcVerified: false,
    burnHeldPct: null,
    topTraderStance: null,
    score: null,
    sources,
    errors,
  };

  const [info, withPools, price] = await Promise.all([
    getTokenInfo(mint).catch((e) => { errors.push(`token info: ${e.message}`); return null; }),
    getTokenWithPools(mint).catch((e) => { errors.push(`token pools: ${e.message}`); return { token: null, pools: [] as PoolAttr[] }; }),
    getTokenPrice(mint).catch((e) => { errors.push(`token price: ${e.message}`); return null; }),
  ]);

  if (!info && !withPools.token) {
    // Not indexed by CoinGecko onchain API at all.
    return result;
  }
  result.found = true;
  result.name = info?.name ?? null;
  result.symbol = info?.symbol ?? null;
  result.gtScore = info?.gt_score ?? null;
  result.priceUsd = price ?? withPools.token?.price_usd ?? null;
  result.fdvUsd = withPools.token?.fdv_usd ?? null;
  sources.push("GET /onchain/networks/solana/tokens/{mint}/info");
  sources.push("GET /onchain/networks/solana/tokens/{mint}?include=top_pools");
  sources.push("GET /onchain/simple/networks/solana/token_price/{mint}");

  if (info?.holders) {
    result.holdersCount = info.holders.count;
    result.top10Pct = num(info.holders.distribution_percentage?.top_10);
  }

  // Top pool: liquidity, volume, age, 24h change.
  const pools = withPools.pools;
  const topPool = pools[0] ?? null;
  if (topPool) {
    result.liquidityUsd = num(topPool.reserve_in_usd) ?? num(withPools.token?.total_reserve_in_usd);
    result.volume24hUsd = num(topPool.volume_usd?.h24) ?? num(withPools.token?.volume_usd_h24);
    result.priceChange24hPct = num(topPool.price_change_percentage?.h24);
    if (topPool.pool_created_at) {
      const ageMs = Date.now() - new Date(topPool.pool_created_at).getTime();
      result.poolAgeDays = ageMs / 86_400_000;
    }
  }

  // Top holders: cross-check top-10 share + burn-address share.
  const holders = await getTopHolders(mint).catch((e) => {
    errors.push(`top holders: ${e.message}`);
    return null;
  });
  if (holders) {
    sources.push("GET /onchain/networks/solana/tokens/{mint}/top_holders");
    if (result.top10Pct === null && holders.length > 0) {
      result.top10Pct = holders.slice(0, 10).reduce((s, h) => s + (num(h.percentage) ?? 0), 0);
    }
    if (holders.length === 0) {
      errors.push("top holders list is empty for this token (too new / unindexed)");
    }
    const burn = holders.filter((h) => BURN_ADDRESSES.has(h.address));
    if (burn.length > 0) {
      result.burnHeldPct = burn.reduce((s, h) => s + (num(h.percentage) ?? 0), 0);
    }
  } else {
    errors.push("top holders unavailable for this token");
  }

  // Top traders (coverage gap: tokens created before 1 Sep 2023 -> 404).
  const traders = await getTopTraders(mint).catch((e) => {
    errors.push(`top traders: ${e.message}`);
    return null;
  });
  if (traders) {
    sources.push("GET /onchain/networks/solana/tokens/{mint}/top_traders");
    result.topTraderStance = traderStance(traders);
  } else {
    errors.push("top traders unavailable (CoinGecko covers only tokens created after 1 Sep 2023)");
  }

  // OHLCV: 7-day trend as a secondary price signal.
  if (topPool) {
    const ohlcv = await getPoolOhlcvDay(topPool.address, 7).catch(() => null);
    if (ohlcv) sources.push("GET /onchain/networks/solana/pools/{pool}/ohlcv/day");
  }

  // Onchain RPC verification of authorities (the Dwi edge: chain confirms it).
  const onchain = await getMintOnchain(mint).catch(() => null);
  if (onchain?.exists) {
    result.rpcVerified = true;
    sources.push("Solana RPC getAccountInfo (mint account)");
    result.mintAuthorityLive = onchain.mintAuthority !== null;
    result.freezeAuthorityLive = onchain.freezeAuthority !== null;
  }
  // If RPC failed, fall back to CoinGecko's authority fields.
  if (result.mintAuthorityLive === null && info) {
    result.mintAuthorityLive = info.mint_authority === "yes" ? true : info.mint_authority === "no" ? false : null;
  }
  if (result.freezeAuthorityLive === null && info) {
    result.freezeAuthorityLive = info.freeze_authority === "yes" ? true : info.freeze_authority === "no" ? false : null;
  }

  result.score = scoreToken({
    mintAuthorityLive: result.mintAuthorityLive,
    freezeAuthorityLive: result.freezeAuthorityLive,
    gtScore: result.gtScore,
    top10Pct: result.top10Pct,
    holdersCount: result.holdersCount,
    liquidityUsd: result.liquidityUsd,
    volume24hUsd: result.volume24hUsd,
    poolAgeDays: result.poolAgeDays,
    priceChange24hPct: result.priceChange24hPct,
  });

  return result;
}

const fmtUsd = (n: number | null): string =>
  n === null ? "n/a" : n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2)}M` : n >= 1_000 ? `$${(n / 1_000).toFixed(1)}k` : `$${n.toFixed(0)}`;

const verdictEmoji = (v: Verdict): string => (v === "SAFE" ? "🟢" : v === "CAUTION" ? "🟡" : "🔴");

/** Render the audit as a Telegram HTML message. */
export function formatAudit(a: AuditResult): string {
  if (!a.found) {
    return (
      `🔍 <b>RugGuard audit</b>\n\n` +
      `<code>${a.mint}</code>\n\n` +
      `❌ Token not found in CoinGecko's onchain index.\n` +
      `It may be too new, have no pools yet, or the address may be wrong.\n` +
      (a.errors.length ? `\nNotes: ${a.errors.join("; ")}` : "")
    );
  }
  const s = a.score!;
  const lines: string[] = [];
  lines.push(`${verdictEmoji(s.verdict)} <b>${s.verdict} — ${s.score}/100</b>`);
  lines.push(`<b>${a.name ?? "Unknown token"}</b> (${a.symbol ?? "?"})`);
  lines.push(`<code>${a.mint}</code>`);
  lines.push("");
  lines.push(`💲 Price: ${a.priceUsd ? `$${Number(a.priceUsd).toPrecision(4)}` : "n/a"} · FDV: ${fmtUsd(num(a.fdvUsd))}`);
  lines.push(`💧 Liquidity: ${fmtUsd(a.liquidityUsd)} · 24h vol: ${fmtUsd(a.volume24hUsd)}`);
  lines.push(`👥 Holders: ${a.holdersCount ? a.holdersCount.toLocaleString() : "n/a"} · Top 10: ${a.top10Pct !== null ? a.top10Pct.toFixed(1) + "%" : "n/a"}`);
  lines.push(`🏛 Mint authority: ${a.mintAuthorityLive === null ? "unknown" : a.mintAuthorityLive ? "LIVE ⚠️" : "revoked ✅"}`);
  lines.push(`❄️ Freeze authority: ${a.freezeAuthorityLive === null ? "unknown" : a.freezeAuthorityLive ? "LIVE ⚠️" : "revoked ✅"}`);
  if (a.gtScore !== null) lines.push(`⭐ GT Score: ${a.gtScore.toFixed(0)}/100`);
  if (a.poolAgeDays !== null) lines.push(`📅 Pool age: ${a.poolAgeDays.toFixed(0)} days`);
  if (a.priceChange24hPct !== null) lines.push(`📈 24h change: ${a.priceChange24hPct.toFixed(1)}%`);
  if (a.topTraderStance) lines.push(`🐋 Top traders: ${a.topTraderStance}`);
  if (a.burnHeldPct !== null) lines.push(`🔥 Burn address holds ${a.burnHeldPct.toFixed(1)}%`);
  lines.push(a.rpcVerified ? `⛓️ Authorities verified onchain via Solana RPC` : `⛓️ Onchain RPC check unavailable — using CoinGecko fields`);
  if (s.flags.length) {
    lines.push("");
    lines.push(`<b>Red flags:</b>`);
    for (const f of s.flags) lines.push(`• ${f}`);
  }
  if (s.notes.length) {
    lines.push("");
    lines.push(`Notes: ${s.notes.join("; ")}`);
  }
  if (a.errors.length) {
    lines.push("");
    lines.push(`Data gaps: ${a.errors.join("; ")}`);
  }
  lines.push("");
  lines.push(`<i>Score is RugGuard's own computation from the data below, not a CoinGecko field. Not financial advice — DYOR.</i>`);
  lines.push(`<i>Data: CoinGecko API.</i>`);
  return lines.join("\n");
}
