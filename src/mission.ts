import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { archiveLedger } from "./ledger.js";
import { initState } from "./state.js";
import { runBenchmark } from "./compare.js";

const FILE = "logs/mission.json";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export type Mission = {
  id: string;
  owner: string;
  mint: string;
  symbol?: string;
  quoteMint: string;
  totalTokens: number;
  maxImpactBps: number;
  maxGapBps: number;
  stopDropPct: number;
  deadline: string;
  pollSeconds: number;
  minSellUsd: number;
  mode: "sim" | "live";
  depositSignature?: string;
  paidOut?: boolean;
  payoutSignatures?: string[];
  createdAt: string;
};

export const newId = () => randomBytes(5).toString("hex");

export function missionFromEnv(): Mission {
  return {
    id: newId(),
    owner: process.env.OWNER_PUBKEY ?? "",
    mint: process.env.TOKEN_MINT ?? "",
    quoteMint: process.env.QUOTE_MINT ?? USDC,
    totalTokens: Number(process.env.SELL_AMOUNT ?? 0),
    maxImpactBps: Number(process.env.MAX_IMPACT_BPS ?? 150),
    maxGapBps: Number(process.env.MAX_QUOTE_GAP_BPS ?? 300),
    stopDropPct: Number(process.env.STOP_DROP_PCT ?? 20),
    deadline: process.env.DEADLINE ?? new Date(Date.now() + 3600_000).toISOString(),
    pollSeconds: Number(process.env.POLL_SECONDS ?? 60),
    minSellUsd: Number(process.env.MIN_SELL_USD ?? 5),
    mode: (process.env.MODE ?? "sim") as "sim" | "live",
    createdAt: new Date().toISOString(),
  };
}

export function loadMission(): Mission | null {
  if (!existsSync(FILE)) return null;
  return JSON.parse(readFileSync(FILE, "utf8")) as Mission;
}

export function saveMission(m: Mission): Mission {
  mkdirSync("logs", { recursive: true });
  writeFileSync(FILE, JSON.stringify(m, null, 2));
  return m;
}

// The active mission, or one built from .env when none was deployed from the dashboard
export function cfg(): Mission {
  return loadMission() ?? missionFromEnv();
}

// Start a mission: fresh ledger, fresh state, dump baseline recorded before the first sale
export async function startMission(m: Mission): Promise<Mission> {
  archiveLedger();
  saveMission(m);
  initState(m.mint, m.totalTokens);
  try {
    const b = await runBenchmark(m.mint, m.quoteMint, m.totalTokens);
    m.symbol = b.symbol;
    saveMission(m);
  } catch (e: any) {
    console.error("[kage] benchmark failed:", e.message);
  }
  console.log(`[kage] mission ${m.id}: sell ${m.totalTokens.toLocaleString()} of ${m.mint} by ${m.deadline} (${m.mode})`);
  return m;
}
