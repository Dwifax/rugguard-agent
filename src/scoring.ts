/**
 * Deterministic safety scoring, written from scratch for RugGuard.
 * Score 0-100. Every input is a measured value from CoinGecko and/or the
 * chain — nothing is guessed. Bands: >=70 SAFE, 45-69 CAUTION, <45 AVOID.
 * These scores are RugGuard's own computation, NOT CoinGecko fields.
 */

export type Verdict = "SAFE" | "CAUTION" | "AVOID";

export interface ScoreInputs {
  mintAuthorityLive: boolean | null; // null = unknown
  freezeAuthorityLive: boolean | null;
  gtScore: number | null; // 0-100
  top10Pct: number | null; // % of supply held by top 10
  holdersCount: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  poolAgeDays: number | null;
  priceChange24hPct: number | null;
}

export interface ScoreBreakdown {
  score: number;
  verdict: Verdict;
  flags: string[]; // red flags found (human-readable)
  notes: string[]; // neutral observations / missing-data notes
  components: { label: string; points: number; max: number }[];
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function scoreToken(input: ScoreInputs): ScoreBreakdown {
  const components: { label: string; points: number; max: number }[] = [];
  const flags: string[] = [];
  const notes: string[] = [];
  let score = 0;

  // --- Authorities (25) ---
  let authPts = 0;
  if (input.mintAuthorityLive === false && input.freezeAuthorityLive === false) {
    authPts = 25;
  } else if (input.mintAuthorityLive === false) {
    authPts = 15;
  } else if (input.freezeAuthorityLive === false) {
    authPts = 10;
  } else if (input.mintAuthorityLive === true || input.freezeAuthorityLive === true) {
    authPts = 0;
  }
  if (input.mintAuthorityLive === true) flags.push("Mint authority is LIVE — supply can be inflated");
  if (input.freezeAuthorityLive === true) flags.push("Freeze authority is LIVE — holders can be frozen");
  if (input.mintAuthorityLive === null || input.freezeAuthorityLive === null) {
    notes.push("Authority state could not be confirmed from all sources");
  }
  components.push({ label: "Authorities revoked", points: authPts, max: 25 });
  score += authPts;

  // --- GT Score (20) ---
  const gtPts = input.gtScore === null ? 0 : Math.round((input.gtScore / 100) * 20);
  if (input.gtScore !== null && input.gtScore < 30) flags.push(`Low GT Score (${input.gtScore.toFixed(0)})`);
  components.push({ label: "GT Score", points: gtPts, max: 20 });
  score += gtPts;

  // --- Top-10 concentration (15, can go negative) ---
  let concPts = 0;
  if (input.top10Pct !== null) {
    if (input.top10Pct < 30) concPts = 15;
    else if (input.top10Pct < 50) concPts = 10;
    else if (input.top10Pct < 70) concPts = 0;
    else concPts = -10;
    if (input.top10Pct >= 70) flags.push(`Top 10 holders own ${input.top10Pct.toFixed(1)}% of supply`);
    else if (input.top10Pct >= 50) flags.push(`Top 10 holders own ${input.top10Pct.toFixed(1)}% — concentrated`);
  } else {
    notes.push("Holder distribution unavailable");
  }
  components.push({ label: "Holder distribution", points: concPts, max: 15 });
  score += concPts;

  // --- Holder count (10) ---
  let holdPts = 0;
  if (input.holdersCount !== null) {
    if (input.holdersCount > 100_000) holdPts = 10;
    else if (input.holdersCount > 10_000) holdPts = 7;
    else if (input.holdersCount > 1_000) holdPts = 4;
    else holdPts = 0;
    if (input.holdersCount < 1_000) flags.push(`Only ${input.holdersCount} holders — thin distribution`);
  }
  components.push({ label: "Holder count", points: holdPts, max: 10 });
  score += holdPts;

  // --- Liquidity (10) ---
  let liqPts = 0;
  if (input.liquidityUsd !== null) {
    if (input.liquidityUsd > 1_000_000) liqPts = 10;
    else if (input.liquidityUsd > 100_000) liqPts = 7;
    else if (input.liquidityUsd > 10_000) liqPts = 3;
    else liqPts = 0;
    if (input.liquidityUsd < 10_000) flags.push(`Very low liquidity ($${Math.round(input.liquidityUsd).toLocaleString()})`);
  } else {
    notes.push("Liquidity data unavailable");
  }
  components.push({ label: "Liquidity depth", points: liqPts, max: 10 });
  score += liqPts;

  // --- 24h volume (5) ---
  let volPts = 0;
  if (input.volume24hUsd !== null) {
    if (input.volume24hUsd > 1_000_000) volPts = 5;
    else if (input.volume24hUsd > 100_000) volPts = 4;
    else if (input.volume24hUsd > 10_000) volPts = 2;
  }
  components.push({ label: "24h volume", points: volPts, max: 5 });
  score += volPts;

  // --- Pool age (5) ---
  let agePts = 0;
  if (input.poolAgeDays !== null) {
    if (input.poolAgeDays > 180) agePts = 5;
    else if (input.poolAgeDays > 30) agePts = 3;
    else if (input.poolAgeDays > 7) agePts = 1;
    if (input.poolAgeDays < 7) flags.push(`Pool is only ${input.poolAgeDays.toFixed(0)} days old`);
  } else {
    notes.push("Pool age unknown");
  }
  components.push({ label: "Pool age", points: agePts, max: 5 });
  score += agePts;

  // --- 24h price action (5, can go negative) ---
  let pxPts = 0;
  if (input.priceChange24hPct !== null) {
    if (input.priceChange24hPct < -50) pxPts = -5;
    else if (input.priceChange24hPct >= -20 && input.priceChange24hPct <= 100) pxPts = 5;
    if (input.priceChange24hPct < -50) flags.push(`Price crashed ${input.priceChange24hPct.toFixed(0)}% in 24h`);
    if (input.priceChange24hPct > 300) flags.push(`Price pumped +${input.priceChange24hPct.toFixed(0)}% in 24h — extreme volatility, dump risk`);
  }
  components.push({ label: "24h price action", points: pxPts, max: 5 });
  score += pxPts;

  score = clamp(Math.round(score), 0, 100);
  const verdict: Verdict = score >= 70 ? "SAFE" : score >= 45 ? "CAUTION" : "AVOID";
  return { score, verdict, flags, notes, components };
}
