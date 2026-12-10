/** CLI test runner: `npx tsx src/cli.ts audit <mint>` / `scan <wallet>`. */
import { runAudit, formatAudit, scanWallet, formatWalletScan } from "./audit.js";

const [cmd, arg] = process.argv.slice(2);
if (cmd === "audit" && arg) {
  const a = await runAudit(arg);
  // Strip HTML tags for terminal output.
  console.log(formatAudit(a).replace(/<\/?[^>]+>/g, ""));
  console.log("\n--- raw ---");
  console.log(JSON.stringify({ ...a, sources: a.sources }, null, 1));
} else if (cmd === "scan" && arg) {
  const s = await scanWallet(arg);
  if (!s) {
    console.log("Wallet not found or no Solana holdings indexed.");
    process.exit(1);
  }
  console.log(formatWalletScan(s).replace(/<\/?[^>]+>/g, ""));
  console.log("\n--- raw ---");
  console.log(JSON.stringify(s, null, 1));
} else {
  console.log("Usage: npx tsx src/cli.ts audit <solana mint> | scan <solana wallet>");
  process.exit(1);
}
