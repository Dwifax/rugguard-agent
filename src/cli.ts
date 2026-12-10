/** CLI test runner: `npx tsx src/cli.ts audit <mint>` / `scan <wallet>`. */
import { runAudit, formatAudit } from "./audit.js";

const [cmd, arg] = process.argv.slice(2);
if (cmd === "audit" && arg) {
  const a = await runAudit(arg);
  // Strip HTML tags for terminal output.
  console.log(formatAudit(a).replace(/<\/?[^>]+>/g, ""));
  console.log("\n--- raw ---");
  console.log(JSON.stringify({ ...a, sources: a.sources }, null, 1));
} else {
  console.log("Usage: npx tsx src/cli.ts audit <solana mint>");
  process.exit(1);
}
