/**
 * Synthetic-update test: drives the REAL grammY bot object with fake
 * Telegram updates, intercepting sendMessage at the API layer so nothing
 * is sent to Telegram. Proves command parsing + audit + formatting work
 * end-to-end through the bot handler.
 * Run: RUGGUARD_AUTOSTART=0 npx tsx src/test-update.ts
 */
process.env.RUGGUARD_AUTOSTART = "0";

const { bot } = await import("./bot.js");

interface Captured {
  method: string;
  text: string;
}
const captured: Captured[] = [];

// Intercept outgoing API calls: capture sendMessage, fake success.
bot.api.config.use(async (prev, method, payload) => {
  if (method === "sendMessage") {
    const p = payload as { text?: string; chat_id?: number | string };
    captured.push({ method, text: p.text ?? "" });
    // grammY transformers must return the RAW Telegram response shape.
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

let updateId = 1000;
async function sendUpdate(text: string) {
  await bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: CHAT,
      from: FROM,
      text,
      entities:
        text.startsWith("/") && text.includes(" ")
          ? [{ offset: 0, length: text.split(" ")[0].length, type: "bot_command" }]
          : text.startsWith("/")
            ? [{ offset: 0, length: text.length, type: "bot_command" }]
            : [],
    },
  });
}

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const QEPE = "A5uLjxNRJEJeR7gUGYGJJePXkFC6Wijq7neJnh3s5AaL";

// Watchdog: never hang silently.
setTimeout(() => { console.error("TEST TIMEOUT after 90s"); process.exit(2); }, 90_000).unref();

console.log("sending /start…");
await sendUpdate("/start");
console.log("sending /audit BONK…");
await sendUpdate(`/audit ${BONK}`);
console.log("sending /audit QEPE…");
await sendUpdate(`/audit ${QEPE}`);
console.log("sending /audit invalid…");
await sendUpdate("/audit not-a-mint");
console.log("sending plain hello…");
await sendUpdate("hello");

console.log(`\n===== CAPTURED ${captured.length} OUTGOING MESSAGES =====`);
for (const [i, c] of captured.entries()) {
  console.log(`\n--- message ${i + 1} (${c.method}) ---`);
  console.log(c.text.replace(/<\/?[^>]+>/g, ""));
}
console.log("\n===== END =====");
process.exit(0);
