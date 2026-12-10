/**
 * Direct Solana RPC verification (free public RPC, no key).
 * Confirms what CoinGecko reports about a mint by reading the chain itself:
 * mint authority + freeze authority live state, parsed from the SPL Token
 * mint account layout (82 bytes). Best-effort: any RPC failure returns
 * null and the audit says so instead of guessing.
 */

const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const RAYDIUM_AMM_PROGRAM = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
/** The incinerator: LP (or token) supply sent here is destroyed. */
const BURN_ADDRESS = "1nc1nerator11111111111111111111111111111111";
/** Quote mints we accept on the other side of a pool when sanity-checking a parse. */
const KNOWN_QUOTES = new Set([
  "So11111111111111111111111111111111111111112", // wSOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58encode(buf: Buffer): string {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58_ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of buf) {
    if (b === 0) s = "1" + s;
    else break;
  }
  return s || "1";
}

/** Known burn / incinerator addresses (holding there = supply destroyed). */
export const BURN_ADDRESSES = new Set([
  "1nc1nerator11111111111111111111111111111111",
]);

export interface MintOnchain {
  exists: boolean;
  ownerProgram: string | null;
  mintAuthority: string | null; // null = revoked (or no mint authority)
  freezeAuthority: string | null; // null = revoked
  supplyRaw: string | null;
  decimals: number | null;
}

interface RpcResponse<T> {
  result?: T;
  error?: { message: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc<T>(method: string, params: unknown[], tries = 0): Promise<T | null> {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res) return null;
  if (!res.ok) return null;
  const j = (await res.json().catch(() => null)) as RpcResponse<T> | null;
  if (!j) return null;
  // The free public RPC rate-limits aggressively: one retry after a pause.
  if (j.error?.message?.includes("Too many requests") && tries < 1) {
    await sleep(2500);
    return rpc<T>(method, params, tries + 1);
  }
  if (j.error) return null;
  return j.result ?? null;
}

export interface LpBurnInfo {
  lpMint: string;
  burnPct: number; // % of LP supply held by the incinerator (0 when none burned)
  poolAddress: string;
}

/**
 * LP burn check, best-effort, Raydium AMM v4 only.
 * Parses the AMM account (752 bytes, verified live on WIF's top pool):
 * baseMint @400, quoteMint @432, lpMint @464. The parse is accepted only
 * when one side is the audited token and the other is a known quote mint —
 * a wrong layout fails safe to null instead of reporting garbage.
 * Burn share = incinerator's balance of the LP mint / total LP supply,
 * read via getTokenAccountsByOwner (light call). NOTE: getTokenLargestAccounts
 * is unusable on free RPCs (persistent 429), so top-LP-holder share is not
 * reported. A 0% burn is normal for established pools — LP may be locked in
 * a locker instead — so this is displayed only, never scored.
 */
export async function getLpBurnInfo(
  poolAddress: string,
  tokenMint: string,
): Promise<LpBurnInfo | null> {
  const acc = await rpc<{
    value: { data: [string, string]; owner: string } | null;
  }>("getAccountInfo", [poolAddress, { encoding: "base64" }]);
  if (!acc || !acc.value) return null;
  if (acc.value.owner !== RAYDIUM_AMM_PROGRAM) return null; // not a Raydium AMM v4 pool
  const buf = Buffer.from(acc.value.data[0], "base64");
  if (buf.length < 496) return null;
  const baseMint = b58encode(buf.subarray(400, 432));
  const quoteMint = b58encode(buf.subarray(432, 464));
  const lpMint = b58encode(buf.subarray(464, 496));
  const sidesMatch =
    (baseMint === tokenMint && KNOWN_QUOTES.has(quoteMint)) ||
    (quoteMint === tokenMint && KNOWN_QUOTES.has(baseMint));
  if (!sidesMatch) return null; // layout mismatch — fail safe
  await sleep(1200); // pace RPC calls: the free endpoint 429s on bursts
  const burnAccs = await rpc<{
    value: { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[];
  }>("getTokenAccountsByOwner", [BURN_ADDRESS, { mint: lpMint }, { encoding: "jsonParsed" }]);
  if (!burnAccs) return null;
  let burned = 0n;
  for (const a of burnAccs.value) {
    burned += BigInt(a.account.data.parsed.info.tokenAmount.amount);
  }
  await sleep(1200);
  const supply = await rpc<{ value: { amount: string } }>("getTokenSupply", [lpMint]);
  if (!supply?.value?.amount) return null;
  const total = BigInt(supply.value.amount);
  if (total === 0n) return null;
  return {
    lpMint,
    burnPct: Number((burned * 10000n) / total) / 100,
    poolAddress,
  };
}

/**
 * Parse an SPL Token mint account (base64, 82 bytes):
 * [0..4)   mintAuthority COption discriminator (u32 LE: 0 = none, 1 = some)
 * [4..36)  mintAuthority pubkey
 * [36..44) supply (u64 LE)
 * [44]     decimals (u8)
 * [45]     isInitialized (u8)
 * [46..50) freezeAuthority COption discriminator
 * [50..82) freezeAuthority pubkey
 */
export async function getMintOnchain(mint: string): Promise<MintOnchain | null> {
  const acc = await rpc<{
    value: { data: [string, string]; owner: string } | null;
  }>("getAccountInfo", [mint, { encoding: "base64" }]);
  if (!acc || !acc.value) return { exists: false, ownerProgram: null, mintAuthority: null, freezeAuthority: null, supplyRaw: null, decimals: null };
  const { data, owner } = acc.value;
  if (owner !== TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) {
    return { exists: true, ownerProgram: owner, mintAuthority: null, freezeAuthority: null, supplyRaw: null, decimals: null };
  }
  const buf = Buffer.from(data[0], "base64");
  if (buf.length < 82) return { exists: true, ownerProgram: owner, mintAuthority: null, freezeAuthority: null, supplyRaw: null, decimals: null };
  const readPubkey = (off: number): string | null => {
    if (buf.readUInt32LE(off) !== 1) return null;
    return buf.subarray(off + 4, off + 36).toString("hex");
  };
  return {
    exists: true,
    ownerProgram: owner,
    mintAuthority: readPubkey(0),
    freezeAuthority: readPubkey(46),
    supplyRaw: buf.readBigUInt64LE(36).toString(),
    decimals: buf.readUInt8(44),
  };
}
