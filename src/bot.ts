/**
 * RugGuard Agent — Telegram bot (@RugGuardssBot).
 * Commands: /start, /help, /audit <solana mint>, /scan <solana wallet>.
 * No funds are ever moved. No trades. Read-only audits.
 */

import { Bot, Context } from "grammy";
import { runAudit, formatAudit, isValidMint } from "./audit.js";
import { getWalletBalances } from "./coingecko.js";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("TELEGRAM_BOT_TOKEN is not set — copy .env.example to .env and add your bot token from @BotFather.");
  process.exit(1);
}

/**
 * grammY's Node shim uses node-fetch, which ignores HTTPS_PROXY — and this
 * VM's egress requires the proxy (direct connections hang). Pass Node's
 * own proxy-aware fetch explicitly, with a 30s timeout so a stalled
 * request fails loudly instead of hanging forever.
 */
const proxyFetch: typeof fetch = (input, init) => {
  // grammY passes a polyfill AbortSignal that Node's fetch rejects inside
  // AbortSignal.any(), so use our own timeout signal instead. The 30s
  // timeout covers hangs; grammY's own call timeout still applies above us.
  const { signal: _ignored, ...rest } = init ?? {};
  return fetch(input, { ...rest, signal: AbortSignal.timeout(30_000) });
};

const bot = new Bot(token, { client: { fetch: proxyFetch } });

const START_TEXT = [
  "🛡️ <b>RugGuard Agent</b> — autonomous Solana token safety auditor.",
  "",
  "Paste any Solana token address and I return a cited safety verdict",
  "(SAFE / CAUTION / AVOID, 0–100) built from CoinGecko onchain data",
  "and verified against the chain itself.",
  "",
  "<b>Commands</b>",
  "/audit <code>&lt;mint&gt;</code> — full safety audit of a token",
  "/scan <code>&lt;wallet&gt;</code> — scan a wallet's holdings for risky tokens",
  "/help — this message",
  "",
  "<i>Data: CoinGecko API. Scores are RugGuard's own, not CoinGecko's.</i>",
  "<i>Not financial advice — DYOR.</i>",
].join("\n");

bot.command("start", (ctx) => ctx.reply(START_TEXT, { parse_mode: "HTML" }));
bot.command("help", (ctx) => ctx.reply(START_TEXT, { parse_mode: "HTML" }));

bot.command("audit", async (ctx) => {
  const mint = ctx.match.trim().split(/\s+/)[0] ?? "";
  if (!mint) {
    await ctx.reply("Usage: /audit <code>&lt;solana mint address&gt;</code>\nExample: <code>/audit DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263</code>", { parse_mode: "HTML" });
    return;
  }
  if (!isValidMint(mint)) {
    await ctx.reply("That doesn't look like a Solana mint address (base58, 32–44 chars). Check it and try again.");
    return;
  }
  await ctx.reply("🔍 Auditing… fetching CoinGecko data + verifying authorities onchain.");
  try {
    const result = await runAudit(mint);
    await ctx.reply(formatAudit(result), { parse_mode: "HTML" });
  } catch (e) {
    console.error("audit failed:", e);
    await ctx.reply("Audit failed — CoinGecko or the Solana RPC didn't respond. Try again in a minute.");
  }
});

bot.command("scan", async (ctx) => {
  const wallet = ctx.match.trim().split(/\s+/)[0] ?? "";
  if (!wallet) {
    await ctx.reply("Usage: /scan <code>&lt;solana wallet address&gt;</code>", { parse_mode: "HTML" });
    return;
  }
  if (!isValidMint(wallet)) {
    await ctx.reply("That doesn't look like a Solana wallet address (base58, 32–44 chars).");
    return;
  }
  await ctx.reply("🔍 Scanning wallet holdings…");
  try {
    const w = await getWalletBalances(wallet);
    if (!w) {
      await ctx.reply("Wallet not found or no Solana holdings indexed.");
      return;
    }
    const rows = w.holdings
      .filter((h) => h.value_usd !== null)
      .sort((a, b) => Number(b.value_usd) - Number(a.value_usd))
      .slice(0, 10);
    const unpriced = w.holdings.filter((h) => h.value_usd === null).length;
    const lines: string[] = [];
    lines.push(`👛 <b>Wallet scan</b> — <code>${wallet.slice(0, 6)}…${wallet.slice(-4)}</code>`);
    lines.push(`Total value: $${Number(w.totalValueUsd ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} across ${w.holdings.length} tokens`);
    lines.push("");
    for (const h of rows) {
      const chg = h.h24_price_change_percentage !== null ? ` (${Number(h.h24_price_change_percentage).toFixed(1)}% 24h)` : "";
      lines.push(`• <b>${h.symbol}</b> — $${Number(h.value_usd).toLocaleString(undefined, { maximumFractionDigits: 0 })}${chg}`);
    }
    if (unpriced > 0) lines.push(`\n⚠️ ${unpriced} holding(s) have no price (unpriced / possible look-alike tokens). Run /audit on their mint to check.`);
    lines.push(`\n<i>Data: CoinGecko API. Run /audit &lt;mint&gt; for a full safety verdict on any holding.</i>`);
    await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
  } catch (e) {
    console.error("scan failed:", e);
    await ctx.reply("Wallet scan failed — CoinGecko didn't respond. Try again in a minute.");
  }
});

// Plain mint address sent without a command = audit it.
bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  if (text.startsWith("/")) return; // unknown command, ignore quietly
  if (isValidMint(text)) {
    await ctx.reply("🔍 Auditing… fetching CoinGecko data + verifying authorities onchain.");
    try {
      const result = await runAudit(text);
      await ctx.reply(formatAudit(result), { parse_mode: "HTML" });
    } catch (e) {
      console.error("audit failed:", e);
      await ctx.reply("Audit failed — CoinGecko or the Solana RPC didn't respond. Try again in a minute.");
    }
  } else {
    await ctx.reply("Send a Solana mint address (or use /audit <code>&lt;mint&gt;</code>). /help for details.", { parse_mode: "HTML" });
  }
});

bot.catch((err) => console.error("bot error:", err));

// Auto-start unless RUGGUARD_AUTOSTART=0 (used by the synthetic-update test).
// Note: bot.start() only resolves when polling stops, so confirm startup
// via onStart, which grammY calls after init + webhook deletion.
if (process.env.RUGGUARD_AUTOSTART !== "0") {
  console.log("RugGuard Agent starting (polling)…");
  bot.start({
    onStart: (info) => console.log(`RugGuard Agent polling as @${info.username}.`),
  });
}

export { bot };
export type { Context };
