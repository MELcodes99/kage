import type { Source } from "./coingecko.js";

export type PoolView = {
  address: string;
  name: string;
  reserveUsd: number;
  tokenSideUsd: number;
  maxSellUsd: number;
};

export type PlanInput = {
  pools: any[];
  poolsSource: Source;
  priceUsd: number;
  priceSource: Source;
  remainingTokens: number;
  deadline: Date;
  now: Date;
  pollSeconds: number;
  maxImpactBps: number;
  urgency: number;
  minSellUsd?: number;
};

export type Decision = {
  action: "sell" | "wait" | "done";
  sellTokens: number;
  sellUsd: number;
  pool?: PoolView;
  reasons: string[];
  sources: Source[];
};

export function viewPools(pools: any[], maxImpactBps: number): PoolView[] {
  const p = maxImpactBps / 10_000;
  return pools
    .map((x) => {
      const reserveUsd = Number(x.attributes.reserve_in_usd ?? 0);
      const tokenSideUsd = reserveUsd / 2;
      const maxSellUsd = tokenSideUsd * (p / (1 - p));
      return { address: x.attributes.address, name: x.attributes.name, reserveUsd, tokenSideUsd, maxSellUsd };
    })
    .filter((v) => v.reserveUsd > 1_000)
    .sort((a, b) => b.maxSellUsd - a.maxSellUsd);
}

export function plan(i: PlanInput): Decision {
  const sources = [i.priceSource, i.poolsSource];
  const minSellUsd = i.minSellUsd ?? Number(process.env.MIN_SELL_USD ?? 5);

  if (i.remainingTokens <= 0) {
    return { action: "done", sellTokens: 0, sellUsd: 0, reasons: ["Nothing left to sell"], sources };
  }

  const views = viewPools(i.pools, i.maxImpactBps);
  const best = views[0];
  if (!best) {
    return { action: "wait", sellTokens: 0, sellUsd: 0, reasons: ["No pool with enough liquidity"], sources };
  }

  const remainingUsd = i.remainingTokens * i.priceUsd;
  const secondsLeft = Math.max(0, (i.deadline.getTime() - i.now.getTime()) / 1000);
  const roundsLeft = Math.max(1, Math.floor(secondsLeft / i.pollSeconds));
  const paceUsd = (remainingUsd / roundsLeft) * i.urgency;
  const capUsd = best.maxSellUsd;

  if (capUsd < minSellUsd) {
    return {
      action: "wait",
      sellTokens: 0,
      sellUsd: 0,
      pool: best,
      reasons: [`Deepest pool can only take $${capUsd.toFixed(2)} within the impact limit, below the $${minSellUsd} minimum. Waiting for liquidity.`],
      sources,
    };
  }

  // Deep liquidity: the whole bag fits in one sale inside the impact limit, so splitting only adds fees and time
  if (remainingUsd <= capUsd) {
    return {
      action: "sell",
      sellTokens: i.remainingTokens,
      sellUsd: remainingUsd,
      pool: best,
      reasons: [
        `Price $${i.priceUsd} (CoinGecko)`,
        `Deepest pool ${best.name}: $${best.reserveUsd.toFixed(0)} liquidity, max sale $${capUsd.toFixed(2)} at ${i.maxImpactBps / 100}% impact`,
        `Whole bag ($${remainingUsd.toFixed(2)}) fits in one sale within the impact limit. No need to split: selling it all now`,
      ],
      sources,
    };
  }

  const target = Math.max(paceUsd, minSellUsd);
  const sellUsd = Math.min(remainingUsd, target, capUsd);
  const sellTokens = sellUsd >= remainingUsd ? i.remainingTokens : sellUsd / i.priceUsd;

  let sizing = "Sized by schedule";
  if (sellUsd === remainingUsd) sizing = "Final sale: selling the remainder";
  else if (sellUsd === capUsd) sizing = "Capped by liquidity";
  else if (sellUsd === minSellUsd) sizing = `Raised to the $${minSellUsd} minimum so fees stay small; will finish early`;

  const reasons = [
    `Price $${i.priceUsd} (CoinGecko)`,
    `Deepest pool ${best.name}: $${best.reserveUsd.toFixed(0)} liquidity, max sale $${capUsd.toFixed(2)} at ${i.maxImpactBps / 100}% impact`,
    `Pace needed: $${paceUsd.toFixed(2)} per round over ${roundsLeft} rounds (urgency x${i.urgency})`,
    sizing,
  ];

  return { action: "sell", sellTokens, sellUsd, pool: best, reasons, sources };
}

// Liquidity-weighted price across pools where this token is the base token (fresher than the token-level price)
export function poolPrice(pools: any[], mint: string): number | null {
  let weight = 0;
  let sum = 0;
  for (const x of pools) {
    if (String(x.relationships?.base_token?.data?.id ?? "") !== `solana_${mint}`) continue;
    const r = Number(x.attributes.reserve_in_usd ?? 0);
    const p = Number(x.attributes.base_token_price_usd ?? 0);
    if (r < 1000 || !p) continue;
    weight += r;
    sum += r * p;
  }
  return weight > 0 ? sum / weight : null;
}
