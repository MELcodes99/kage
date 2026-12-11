import "dotenv/config";
import { getToken } from "./coingecko.js";
import { getQuote } from "./guard.js";

const BASE = process.env.COINGECKO_BASE!;
const KEY = process.env.COINGECKO_API_KEY!;
const HEADER = BASE.includes("pro-api") ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SKIP = new Set([USDC, "So11111111111111111111111111111111111111112", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
const BAG_USD = Number(process.argv[2] ?? 3000);

const res = await fetch(`${BASE}/onchain/networks/solana/trending_pools?page=1`, { headers: { [HEADER]: KEY } });
const pools: any[] = ((await res.json()) as any).data ?? [];

const seen = new Set<string>();
const picks = pools
  .map((p) => ({
    name: p.attributes.name,
    reserve: Number(p.attributes.reserve_in_usd ?? 0),
    mint: String(p.relationships?.base_token?.data?.id ?? "").replace("solana_", ""),
  }))
  .filter((p) => p.reserve >= 30_000 && p.reserve <= 600_000 && p.mint && !SKIP.has(p.mint))
  .filter((p) => (seen.has(p.mint) ? false : (seen.add(p.mint), true)))
  .slice(0, 8);

console.log(`Dumping a $${BAG_USD} bag at once (CoinGecko trending pools + Jupiter quote):\n`);
for (const p of picks) {
  try {
    const t = await getToken(p.mint);
    const a = t.data.data.attributes;
    const price = Number(a.price_usd);
    const tokens = BAG_USD / price;
    const q = await getQuote(p.mint, USDC, BigInt(Math.floor(tokens * 10 ** Number(a.decimals))), 5000);
    const got = Number(q.outAmount) / 1e6;
    const loss = ((BAG_USD - got) / BAG_USD) * 100;
    console.log(`${(a.symbol ?? "?").padEnd(10)} pool $${p.reserve.toFixed(0).padStart(7)}  dump loss ${loss.toFixed(2).padStart(6)}%  mint ${p.mint}`);
  } catch (e: any) {
    console.log(`${p.name}: skipped (${String(e.message).slice(0, 50)})`);
  }
}
