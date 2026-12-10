/**
 * GET /api/audit?mint=<solana mint> — runs the full RugGuard audit and
 * returns the result as JSON. The CoinGecko key stays server-side.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { runAudit, isValidMint } from "../src/audit.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const mint = typeof req.query.mint === "string" ? req.query.mint.trim() : "";
  if (!mint || !isValidMint(mint)) {
    res.status(400).json({ error: "Pass a valid Solana mint address as ?mint=" });
    return;
  }
  try {
    const result = await runAudit(mint);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(result);
  } catch (e) {
    console.error("audit failed:", e);
    res.status(502).json({ error: "CoinGecko or the Solana RPC did not respond. Try again in a minute." });
  }
}
