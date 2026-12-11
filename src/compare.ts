import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { getToken, getTokenPools, type Source } from "./coingecko.js";
import { poolPrice } from "./planner.js";
import { getQuote } from "./guard.js";
import { readAll } from "./ledger.js";

const FILE = "logs/benchmark.json";

export type Benchmark = {
  at: string;
  totalTokens: number;
  symbol: string;
  priceUsd: number;
  marketValueUsd: number;
  dumpReceivedUsd: number;
  dumpLossPct: number;
  jupImpactBps: number;
  sources: Source[];
};

// Real Jupiter quote for selling the WHOLE bag in one swap (quote only, never executed)
export async function runBenchmark(mint: string, quoteMint: string, totalTokens: number): Promise<Benchmark> {
  const [t, u, pl] = await Promise.all([getToken(mint), getToken(quoteMint), getTokenPools(mint)]);
  const a = t.data.data.attributes;
  const b = u.data.data.attributes;
  const priceUsd = poolPrice(pl.data.data, mint) ?? Number(a.price_usd);
  const outPrice = Number(b.price_usd);
  const raw = BigInt(Math.floor(totalTokens * 10 ** Number(a.decimals)));
  const q = await getQuote(mint, quoteMint, raw, 5000);

  const dumpReceivedUsd = (Number(q.outAmount) / 10 ** Number(b.decimals)) * outPrice;
  const marketValueUsd = totalTokens * priceUsd;
  const bm: Benchmark = {
    at: new Date().toISOString(),
    totalTokens,
    symbol: a.symbol ?? "TOKEN",
    priceUsd,
    marketValueUsd,
    dumpReceivedUsd,
    dumpLossPct: ((marketValueUsd - dumpReceivedUsd) / marketValueUsd) * 100,
    jupImpactBps: Number(q.priceImpactPct ?? 0) * 10_000,
    sources: [t.source, u.source, { endpoint: "jupiter /quote (full amount, not executed)", fetchedAt: new Date().toISOString() }],
  };
  mkdirSync("logs", { recursive: true });
  writeFileSync(FILE, JSON.stringify(bm, null, 2));
  return bm;
}

export function loadBenchmark(): Benchmark | null {
  if (!existsSync(FILE)) return null;
  return JSON.parse(readFileSync(FILE, "utf8")) as Benchmark;
}


// Kage's execution cost: what each sale lost vs the CoinGecko price at that moment
// (same yardstick as the dump number, so market drift does not flatter or punish Kage)
export function kageScore() {
  const b = loadBenchmark();
  if (!b) return null;
  const sells = readAll().filter((e) => e.action === "sell" && e.at >= b.at);
  const marketUsd = sells.reduce((s, e) => s + (e.sellUsd ?? 0), 0);
  const received = sells.reduce((s, e) => s + (e.receivedUsd ?? 0), 0);
  if (marketUsd === 0) return { sales: 0, marketUsd, received, costPct: null as number | null };
  return { sales: sells.length, marketUsd, received, costPct: ((marketUsd - received) / marketUsd) * 100 };
}

const fmt = (v: number) => (v >= 0 ? "-" : "+") + Math.abs(v).toFixed(2) + "%";

export function cardsHtml(): string {
  const b = loadBenchmark();
  if (!b) return "";
  const k = kageScore();
  return (
    `<div class="card"><span class="muted">Dump all at once</span><b style="color:#f08a8a">${fmt(b.dumpLossPct)}</b>` +
    `<span class="muted">$${b.dumpReceivedUsd.toFixed(2)} of $${b.marketValueUsd.toFixed(2)}</span></div>` +
    `<div class="card"><span class="muted">Kage execution cost</span><b style="color:#7ee0a1">${k?.costPct == null ? "n/a" : fmt(k.costPct)}</b>` +
    `<span class="muted">${k && k.sales > 0 ? `$${k.received.toFixed(2)} of $${k.marketUsd.toFixed(2)} over ${k.sales} sales` : "vs CoinGecko price at each sale"}</span></div>`
  );
}
