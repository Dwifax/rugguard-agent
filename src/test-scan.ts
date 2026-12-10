/**
 * Synthetic-update test for /scan: drives the REAL grammY bot object with
 * a fake Telegram update, intercepting sendMessage at the API layer so
 * nothing is sent to Telegram. Proves the /scan handler + scanWallet +
 * formatting work end-to-end through the bot.
 * Run: node --env-file=.env ./node_modules/tsx/dist/cli.mjs src/test-scan.ts <wallet>
 */
process.env.RUGGUARD_AUTOSTART = "0";

const { bot } = await import("./bot.js");

interface Captured {
  method: string;
  text: string;
}
const captured: Captured[] = [];

bot.api.config.use(async (prev, method, payload) => {
  if (method === "sendMessage") {
    const p = payload as { text?: string; chat_id?: number | string };
    captured.push({ method, text: p.text ?? "" });
    return {
      ok: true,
      result: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: 1, type: "private" },
        text: p.text ?? "",
      },
    } as never;
  }
  return prev(method, payload);
});

const CHAT = { id: 999001, type: "private" as const, first_name: "Tester" };
const FROM = { id: 999001, is_bot: false, first_name: "Tester", username: "tester" };

await bot.init();
console.log(`Bot initialized as @${bot.botInfo.username}`);

const wallet = process.argv[2];
if (!wallet) {
  console.error("Usage: test-scan.ts <wallet>");
  process.exit(1);
}

setTimeout(() => { console.error("TEST TIMEOUT after 150s"); process.exit(2); }, 150_000).unref();

let updateId = 2000;
await bot.handleUpdate({
  update_id: updateId++,
  message: {
    message_id: updateId,
    date: Math.floor(Date.now() / 1000),
    chat: CHAT,
    from: FROM,
    text: `/scan ${wallet}`,
    entities: [{ offset: 0, length: 5, type: "bot_command" }],
  },
});

console.log(`\n===== CAPTURED ${captured.length} OUTGOING MESSAGES =====`);
for (const [i, c] of captured.entries()) {
  console.log(`\n--- message ${i + 1} (${c.method}) ---`);
  console.log(c.text.replace(/<\/?[^>]+>/g, ""));
}
console.log("\n===== END =====");
process.exit(0);
