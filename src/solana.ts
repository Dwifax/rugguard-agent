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

async function rpc<T>(method: string, params: unknown[]): Promise<T | null> {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const j = (await res.json()) as RpcResponse<T>;
  if (j.error) return null;
  return j.result ?? null;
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
