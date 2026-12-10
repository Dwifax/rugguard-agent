/**
 * CoinGecko Pro API client (Analyst plan).
 * Base: https://pro-api.coingecko.com/api/v3, header x-cg-pro-api-key.
 * All functions return null on 404 (token/pool not indexed) instead of
 * throwing, so the audit can degrade gracefully and say so.
 */

const BASE = "https://pro-api.coingecko.com/api/v3";
export const NETWORK = "solana";

function apiKey(): string {
  const k = process.env.COINGECKO_API_KEY;
  if (!k) throw new Error("COINGECKO_API_KEY is not set (see .env.example)");
  return k;
}

async function cg<T>(path: string): Promise<T | null> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "x-cg-pro-api-key": apiKey(), accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`CoinGecko ${path} -> HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

export interface TokenInfo {
  name: string;
  symbol: string;
  coingecko_coin_id: string | null;
  gt_score: number | null;
  mint_authority: "yes" | "no" | null;
  freeze_authority: "yes" | "no" | null;
  total_supply: string | null;
  holders: {
    count: number | null;
    distribution_percentage: {
      top_10: string | null;
      "11_20": string | null;
      "21_40": string | null;
      rest: string | null;
    } | null;
  } | null;
}

export interface TokenData {
  price_usd: string | null;
  fdv_usd: string | null;
  total_reserve_in_usd: string | null;
  volume_usd_h24: string | null;
  market_cap_usd: string | null;
}

export interface PoolAttr {
  id: string;
  address: string;
  name: string;
  base_token_price_usd: string | null;
  quote_token_price_usd: string | null;
  base_token_price_native_currency: string | null;
  quote_token_price_native_currency: string | null;
  pool_created_at: string | null;
  fdv_usd: string | null;
  market_cap_usd: string | null;
  price_change_percentage: { h1: string | null; h24: string | null } | null;
  volume_usd: { h24: string | null } | null;
  reserve_in_usd: string | null;
  transactions: { h24: { buys: number; sells: number } } | null;
}

export interface TopHolder {
  rank: number;
  address: string;
  label: string | null;
  amount: string;
  percentage: string;
  value: string;
}

export interface TopTrader {
  address: string;
  realized_pnl_usd: string;
  unrealized_pnl_usd: string;
  token_balance: string;
  average_buy_price_usd: string;
  average_sell_price_usd: string;
  total_buy_count: number;
  total_sell_count: number;
}

export interface WalletHolding {
  address: string;
  name: string;
  symbol: string;
  token_type: string;
  balance: string;
  price_usd: string | null;
  value_usd: string | null;
  h24_price_change_percentage: string | null;
  coingecko_coin_id: string | null;
}

/** GET /onchain/networks/solana/tokens/{address}/info */
export async function getTokenInfo(mint: string): Promise<TokenInfo | null> {
  const j = await cg<{ data: { attributes: TokenInfo } }>(
    `/onchain/networks/${NETWORK}/tokens/${mint}/info`,
  );
  return j?.data?.attributes ?? null;
}

/** GET /onchain/networks/solana/tokens/{address}?include=top_pools */
export async function getTokenWithPools(
  mint: string,
): Promise<{ token: TokenData | null; pools: PoolAttr[] }> {
  const j = await cg<{
    data: { attributes: TokenData };
    included?: { id: string; attributes: PoolAttr & { address: string } }[];
  }>(`/onchain/networks/${NETWORK}/tokens/${mint}?include=top_pools`);
  if (!j) return { token: null, pools: [] };
  const pools = (j.included ?? []).map((p) => ({
    ...p.attributes,
    id: p.id,
    address: p.id.split("_", 2)[1] ?? p.id,
  }));
  return { token: j.data?.attributes ?? null, pools };
}

/** GET /onchain/simple/networks/solana/token_price/{addresses} */
export async function getTokenPrice(mint: string): Promise<string | null> {
  const j = await cg<{
    data: { attributes: { token_prices: Record<string, string> } };
  }>(`/onchain/simple/networks/${NETWORK}/token_price/${mint}`);
  return j?.data?.attributes?.token_prices?.[mint] ?? null;
}

/** GET /onchain/networks/solana/tokens/{address}/top_holders */
export async function getTopHolders(mint: string): Promise<TopHolder[] | null> {
  const j = await cg<{
    data: { attributes: { holders: TopHolder[] } };
  }>(`/onchain/networks/${NETWORK}/tokens/${mint}/top_holders`);
  return j?.data?.attributes?.holders ?? null;
}

/**
 * GET /onchain/networks/solana/tokens/{address}/top_traders
 * Coverage gap (verified live): only tokens created after 1 Sep 2023.
 * Older tokens (e.g. BONK, 2022) return 404 -> null.
 */
export async function getTopTraders(mint: string): Promise<TopTrader[] | null> {
  const j = await cg<{
    data: { attributes: { traders: TopTrader[] } };
  }>(`/onchain/networks/${NETWORK}/tokens/${mint}/top_traders`);
  return j?.data?.attributes?.traders ?? null;
}

/** GET /onchain/networks/solana/pools/{pool}/ohlcv/day */
export async function getPoolOhlcvDay(
  poolAddress: string,
  limit = 7,
): Promise<number[][] | null> {
  const j = await cg<{
    data: { attributes: { ohlcv_list: number[][] } };
  }>(
    `/onchain/networks/${NETWORK}/pools/${poolAddress}/ohlcv/day?limit=${limit}`,
  );
  return j?.data?.attributes?.ohlcv_list ?? null;
}

/** GET /onchain/wallets/{address}/balances?networks=solana */
export async function getWalletBalances(
  wallet: string,
): Promise<{ totalValueUsd: string | null; holdings: WalletHolding[] } | null> {
  const j = await cg<{
    data: { attributes: { total_value_usd: string | null; balances: WalletHolding[] } };
  }>(`/onchain/wallets/${wallet}/balances?networks=${NETWORK}`);
  if (!j) return null;
  return {
    totalValueUsd: j.data.attributes.total_value_usd,
    holdings: j.data.attributes.balances ?? [],
  };
}

/** GET /onchain/networks/solana/trending_pools */
export async function getTrendingPools(): Promise<
  { address: string; name: string }[] | null
> {
  const j = await cg<{
    data: { id: string; attributes: { name: string } }[];
  }>(`/onchain/networks/${NETWORK}/trending_pools`);
  if (!j) return null;
  return j.data.map((p) => ({
    address: p.id.split("_", 2)[1] ?? p.id,
    name: p.attributes.name,
  }));
}
