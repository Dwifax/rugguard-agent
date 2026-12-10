/**
 * GET /api/scan?wallet=<solana wallet> — scans a wallet's holdings and
 * returns per-token verdicts, riskiest first. The CoinGecko key stays
 * server-side. Audits run 3-at-a-time to fit in a serverless timeout.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { scanWallet, isValidMint } from "../src/audit.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const wallet = typeof req.query.wallet === "string" ? req.query.wallet.trim() : "";
  if (!wallet || !isValidMint(wallet)) {
    res.status(400).json({ error: "Pass a valid Solana wallet address as ?wallet=" });
    return;
  }
  try {
    const result = await scanWallet(wallet, 4, 3);
    if (!result) {
      res.status(404).json({ error: "Wallet not found or no Solana holdings indexed." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(result);
  } catch (e) {
    console.error("scan failed:", e);
    res.status(502).json({ error: "CoinGecko did not respond. Try again in a minute." });
  }
}
