/**
 * RugGuard watchdog: re-audits the watchlist on a schedule (GitHub Actions
 * hourly cron) and alerts on changes — authority flipped live, score drop,
 * holder-concentration jump, or liquidity drop. First sight of a token
 * records a silent baseline; alerts fire only on changes after that.
 * Dedup: at most one alert per token per 6h.
 *
 * Env: COINGECKO_API_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_ALERT_CHAT_ID.
 * Run: npx tsx src/watchdog.ts [--dry-run] [--watchlist path] [--state path]
 * No funds are ever moved. Read-only audits + Telegram alerts.
 */
import fs from "node:fs";
import path from "node:path";
import { runAudit } from "./audit.js";

const WATCHLIST = process.argv.includes("--watchlist")
  ? process.argv[process.argv.indexOf("--watchlist") + 1]
  : path.join(process.cwd(), "watchlist.json");
const STATE_FILE = process.argv.includes("--state")
  ? process.argv[process.argv.indexOf("--state") + 1]
  : path.join(process.cwd(), "watchdog-state.json");
const DRY_RUN = process.argv.includes("--dry-run");
const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

interface WatchEntry {
  mint: string;
  label: string;
}
interface TokenState {
  score: number | null;
  verdict: string | null;
  top10Pct: number | null;
  liquidityUsd: number | null;
  mintAuthorityLive: boolean | null;
  freezeAuthorityLive: boolean | null;
  lastAlertTs: number | null;
  lastCheckTs: number;
}
type State = Record<string, TokenState>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendAlert(text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_ALERT_CHAT_ID;
  if (!token || !chatId) {
    console.log("[watchdog] no Telegram credentials — alert not sent:\n" + text);
    return;
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) console.error("[watchdog] Telegram send failed:", res.status, (await res.text()).slice(0, 200));
}

function detectChanges(prev: TokenState, curr: TokenState, label: string, mint: string): string[] {
  const alerts: string[] = [];
  if (prev.mintAuthorityLive === false && curr.mintAuthorityLive === true) {
    alerts.push(`🚨 <b>${label}</b>: mint authority turned LIVE — supply can now be inflated.`);
  }
  if (prev.freezeAuthorityLive === false && curr.freezeAuthorityLive === true) {
    alerts.push(`🚨 <b>${label}</b>: freeze authority turned LIVE — holders can now be frozen.`);
  }
  if (prev.score !== null && curr.score !== null && curr.score <= prev.score - 20) {
    alerts.push(`📉 <b>${label}</b>: safety score dropped ${prev.score} → ${curr.score}.`);
  }
  if (prev.top10Pct !== null && curr.top10Pct !== null && curr.top10Pct >= prev.top10Pct + 15) {
    alerts.push(`🐋 <b>${label}</b>: top-10 concentration jumped ${prev.top10Pct.toFixed(1)}% → ${curr.top10Pct.toFixed(1)}%.`);
  }
  if (prev.liquidityUsd !== null && curr.liquidityUsd !== null && curr.liquidityUsd <= prev.liquidityUsd * 0.7) {
    alerts.push(`💧 <b>${label}</b>: liquidity fell ${prev.liquidityUsd.toLocaleString()} → ${curr.liquidityUsd.toLocaleString()} USD (−30%+).`);
  }
  if (prev.verdict && curr.verdict && prev.verdict !== curr.verdict) {
    const worse = (prev.verdict === "SAFE" && curr.verdict !== "SAFE") || (prev.verdict === "CAUTION" && curr.verdict === "AVOID");
    if (worse) alerts.push(`⚠️ <b>${label}</b>: verdict worsened ${prev.verdict} → ${curr.verdict}.`);
  }
  return alerts.map((a) => `${a}\n<code>${mint}</code>`);
}

async function main(): Promise<void> {
  const list: WatchEntry[] = JSON.parse(fs.readFileSync(WATCHLIST, "utf8"));
  const state: State = fs.existsSync(STATE_FILE)
    ? (JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as State)
    : {};
  const now = Date.now();
  let alertCount = 0;

  for (const { mint, label } of list) {
    console.log(`[watchdog] checking ${label} (${mint})…`);
    let audit;
    try {
      audit = await runAudit(mint);
    } catch (e) {
      console.error(`[watchdog] audit failed for ${label}:`, (e as Error).message);
      await sleep(500);
      continue;
    }
    if (!audit.found || !audit.score) {
      console.log(`[watchdog] ${label}: not indexed, skipping.`);
      await sleep(500);
      continue;
    }
    const curr: TokenState = {
      score: audit.score.score,
      verdict: audit.score.verdict,
      top10Pct: audit.top10Pct,
      liquidityUsd: audit.liquidityUsd,
      mintAuthorityLive: audit.mintAuthorityLive,
      freezeAuthorityLive: audit.freezeAuthorityLive,
      lastAlertTs: state[mint]?.lastAlertTs ?? null,
      lastCheckTs: now,
    };
    const prev = state[mint];
    if (!prev) {
      console.log(`[watchdog] ${label}: baseline recorded (score ${curr.score}, no alert).`);
    } else {
      const changes = detectChanges(prev, curr, label, mint);
      const cooledDown = !prev.lastAlertTs || now - prev.lastAlertTs > ALERT_COOLDOWN_MS;
      if (changes.length > 0 && cooledDown) {
        const text = `🛡️ <b>RugGuard watchdog</b>\n\n${changes.join("\n")}`;
        if (DRY_RUN) {
          console.log("[watchdog] DRY RUN — would alert:\n" + text);
        } else {
          await sendAlert(text);
          curr.lastAlertTs = now;
          alertCount++;
        }
      } else if (changes.length > 0) {
        console.log(`[watchdog] ${label}: ${changes.length} change(s) but inside 6h cooldown — suppressed.`);
      } else {
        console.log(`[watchdog] ${label}: no change (score ${curr.score}).`);
      }
    }
    state[mint] = curr;
    await sleep(500);
  }

  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
  console.log(`[watchdog] done. ${list.length} token(s) checked, ${alertCount} alert(s) sent.`);
}

await main();
