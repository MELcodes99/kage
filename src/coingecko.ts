import "dotenv/config";

const BASE = process.env.COINGECKO_BASE ?? "https://pro-api.coingecko.com/api/v3";
const KEY = process.env.COINGECKO_API_KEY ?? "";
const IS_PRO = BASE.includes("pro-api");
const NETWORK = "solana";

export type Source = { endpoint: string; fetchedAt: string };
export type Sourced<T> = { data: T; source: Source };

async function cg<T>(path: string): Promise<Sourced<T>> {
  if (!KEY) throw new Error("COINGECKO_API_KEY is missing in .env");
  const url = `${BASE}${path}`;
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      [IS_PRO ? "x-cg-pro-api-key" : "x-cg-demo-api-key"]: KEY,
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`CoinGecko ${res.status} on ${path}: ${body.slice(0, 200)}`);
  }
  const json = (await res.json()) as T;
  return { data: json, source: { endpoint: path, fetchedAt: new Date().toISOString() } };
}

// Token info: price, reserves, supply
export function getToken(mint: string) {
  return cg<any>(`/onchain/networks/${NETWORK}/tokens/${mint}`);
}

// All pools for a token, sorted by liquidity
export function getTokenPools(mint: string) {
  return cg<any>(`/onchain/networks/${NETWORK}/tokens/${mint}/pools?page=1`);
}

// Recent trades in one pool
export function getPoolTrades(pool: string) {
  return cg<any>(`/onchain/networks/${NETWORK}/pools/${pool}/trades`);
}

// Candles for one pool (timeframe: minute, hour, day)
export function getPoolOhlcv(pool: string, timeframe = "minute", aggregate = 15) {
  return cg<any>(
    `/onchain/networks/${NETWORK}/pools/${pool}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=100`
  );
}

// Top holders of a token (needs Analyst key)
export function getTopHolders(mint: string) {
  return cg<any>(`/onchain/networks/${NETWORK}/tokens/${mint}/top_holders`);
}

// Simple onchain USD price for one or more mints
export function getOnchainPrice(mints: string[]) {
  return cg<any>(`/onchain/simple/networks/${NETWORK}/token_price/${mints.join(",")}`);
}

// Up to 30 tokens in one call: symbol, name, image, price
export function getTokensMulti(mints: string[]) {
  return cg<any>(`/onchain/networks/${NETWORK}/tokens/multi/${mints.slice(0, 30).join(",")}`);
}
