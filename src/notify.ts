import "dotenv/config";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";
const CHAT = process.env.TELEGRAM_CHAT_ID ?? "";

export async function notify(text: string): Promise<boolean> {
  if (!TOKEN || !CHAT || TOKEN.startsWith("your_")) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: CHAT,
        text: `${text}\n\nMarket data: CoinGecko`,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    console.log("[notify] Telegram skipped (unreachable from this network)");
    return false;
  }
}
