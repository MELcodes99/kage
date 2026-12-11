import { getTopHolders, getPoolTrades, type Source } from "./coingecko.js";

export type RadarResult = {
  urgency: number;
  reasons: string[];
  sources: Source[];
};

type Snapshot = Map<string, number>;
let lastHolders: Snapshot | null = null;
let lastMint = "";

function holdersFrom(raw: any): { address: string; amount: number }[] {
  const list =
    raw?.data?.attributes?.holders ??
    raw?.data?.attributes?.top_holders ??
    (Array.isArray(raw?.data) ? raw.data : []);
  return (list as any[])
    .map((h) => ({
      address: h.address ?? h.attributes?.address,
      amount: Number(h.amount ?? h.attributes?.amount ?? 0),
    }))
    .filter((h) => h.address && h.amount > 0);
}

export async function scan(mint: string, poolAddress: string): Promise<RadarResult> {
  if (mint !== lastMint) {
    lastHolders = null;
    lastMint = mint;
  }
  const reasons: string[] = [];
  const sources: Source[] = [];
  let urgency = 1;

  // Signal 1: top holders cutting their positions
  try {
    const th = await getTopHolders(mint);
    sources.push(th.source);
    const holders = holdersFrom(th.data);
    if (holders.length === 0) throw new Error("no holder data for this token");
    const now: Snapshot = new Map(holders.map((h) => [h.address, h.amount]));
    if (lastHolders) {
      const sellers: string[] = [];
      for (const [addr, prev] of lastHolders) {
        const cur = now.get(addr) ?? 0;
        if (prev > 0 && (prev - cur) / prev >= 0.05) sellers.push(addr);
      }
      if (sellers.length > 0) {
        urgency = Math.max(urgency, 2);
        reasons.push(`Top holders reducing: ${sellers.length} wallet(s) cut 5%+ since last check (${sellers.map((s) => s.slice(0, 4) + "..." + s.slice(-4)).join(", ")})`);
      } else {
        reasons.push(`Top ${holders.length} holders steady`);
      }
    } else {
      reasons.push(`Top holders baseline saved (${holders.length} wallets)`);
    }
    lastHolders = now;
  } catch (e: any) {
    reasons.push(`Top holders skipped (${String(e.message).slice(0, 60)})`);
  }

  // Signal 2: sell pressure in the deepest pool
  try {
    const tr = await getPoolTrades(poolAddress);
    sources.push(tr.source);
    const trades: any[] = tr.data?.data ?? [];
    let buys = 0;
    let sells = 0;
    for (const t of trades) {
      const usd = Number(t.attributes?.volume_in_usd ?? 0);
      if (t.attributes?.kind === "sell") sells += usd;
      else buys += usd;
    }
    const ratio = buys > 0 ? sells / buys : sells > 0 ? Infinity : 0;
    reasons.push(`Recent trades: $${sells.toFixed(0)} sold vs $${buys.toFixed(0)} bought (${trades.length} trades)`);
    if (ratio > 2) {
      urgency = Math.max(urgency, 1.5);
      reasons.push("Sell pressure high: sells more than 2x buys");
    }
  } catch (e: any) {
    reasons.push(`Trades unavailable, skipped (${String(e.message).slice(0, 60)})`);
  }

  reasons.push(`Urgency x${urgency}`);
  return { urgency, reasons, sources };
}
