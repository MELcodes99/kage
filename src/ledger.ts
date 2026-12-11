import { mkdirSync, appendFileSync, readFileSync, existsSync } from "node:fs";
import type { Source } from "./coingecko.js";

const DIR = "logs";
const FILE = `${DIR}/ledger.jsonl`;

export type Entry = {
  at: string;
  round: number;
  action: "sell" | "wait" | "blocked" | "done" | "paused" | "stopped" | "error";
  mode: "sim" | "live";
  sellTokens?: number;
  sellUsd?: number;
  receivedUsd?: number;
  pool?: string;
  signature?: string;
  urgency?: number;
  reasons: string[];
  sources: Source[];
};

export function record(e: Omit<Entry, "at">): Entry {
  mkdirSync(DIR, { recursive: true });
  const entry: Entry = { at: new Date().toISOString(), ...e };
  appendFileSync(FILE, JSON.stringify(entry) + "\n");
  return entry;
}

export function readAll(): Entry[] {
  if (!existsSync(FILE)) return [];
  return readFileSync(FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Entry);
}

export function totals() {
  const sells = readAll().filter((e) => e.action === "sell");
  return {
    sales: sells.length,
    tokensSold: sells.reduce((s, e) => s + (e.sellTokens ?? 0), 0),
    usdReceived: sells.reduce((s, e) => s + (e.receivedUsd ?? 0), 0),
  };
}

import { renameSync } from "node:fs";
export function archiveLedger() {
  if (existsSync(FILE)) renameSync(FILE, `${DIR}/ledger-${Date.now()}.jsonl`);
}
