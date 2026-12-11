import "dotenv/config";
import type { Source } from "./coingecko.js";

const JUP = process.env.JUPITER_BASE ?? "https://lite-api.jup.ag/swap/v1";

export type Quote = any;

export type GuardResult = {
  ok: boolean;
  quote?: Quote;
  impliedPriceUsd: number;
  marketPriceUsd: number;
  gapBps: number;
  jupImpactBps: number;
  reasons: string[];
  sources: Source[];
};

export async function getQuote(inputMint: string, outputMint: string, amountRaw: bigint, slippageBps = 50) {
  const url = `${JUP}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Jupiter quote ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as Quote;
}

export async function checkQuote(args: {
  inputMint: string;
  outputMint: string;
  sellTokens: number;
  inDecimals: number;
  outDecimals: number;
  marketPriceUsd: number;    // CoinGecko price of the token being sold
  outPriceUsd: number;       // CoinGecko price of what we receive (e.g. USDC)
  priceSources: Source[];
  maxGapBps: number;
  maxImpactBps: number;
}): Promise<GuardResult> {
  const amountRaw = BigInt(Math.floor(args.sellTokens * 10 ** args.inDecimals));
  const quote = await getQuote(args.inputMint, args.outputMint, amountRaw);

  const inUi = Number(quote.inAmount) / 10 ** args.inDecimals;
  const outUi = Number(quote.outAmount) / 10 ** args.outDecimals;
  const impliedPriceUsd = (outUi * args.outPriceUsd) / inUi;

  // positive gap = quote pays less than market
  const gapBps = ((args.marketPriceUsd - impliedPriceUsd) / args.marketPriceUsd) * 10_000;
  const jupImpactBps = Number(quote.priceImpactPct ?? 0) * 10_000;

  const reasons: string[] = [
    `Jupiter quote: ${inUi.toFixed(2)} in -> ${outUi.toFixed(6)} out, implied price $${impliedPriceUsd.toPrecision(6)}`,
    `CoinGecko market price $${args.marketPriceUsd.toPrecision(6)}, gap ${gapBps.toFixed(1)} bps (limit ${args.maxGapBps})`,
    `Jupiter price impact ${jupImpactBps.toFixed(1)} bps (limit ${args.maxImpactBps})`,
  ];

  let ok = true;
  if (gapBps > args.maxGapBps) {
    ok = false;
    reasons.push("BLOCKED: quote is too far below the CoinGecko market price");
  }
  if (jupImpactBps > args.maxImpactBps) {
    ok = false;
    reasons.push("BLOCKED: price impact above the limit");
  }
  if (ok) reasons.push("PASSED: quote is in line with the market");

  return { ok, quote, impliedPriceUsd, marketPriceUsd: args.marketPriceUsd, gapBps, jupImpactBps, reasons, sources: args.priceSources };
}
