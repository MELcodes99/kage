import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";

const FILE = "logs/state.json";

export type Status = "running" | "paused" | "cancelled" | "stopped" | "done";

export type State = {
  mint: string;
  totalTokens: number;
  remainingTokens: number;
  startPriceUsd: number | null;
  round: number;
  status: Status;
  updatedAt: string;
};

export function loadState(): State | null {
  if (!existsSync(FILE)) return null;
  return JSON.parse(readFileSync(FILE, "utf8")) as State;
}

export function saveState(s: State): State {
  mkdirSync("logs", { recursive: true });
  s.updatedAt = new Date().toISOString();
  writeFileSync(FILE, JSON.stringify(s, null, 2));
  return s;
}

export function initState(mint: string, totalTokens: number): State {
  return saveState({
    mint,
    totalTokens,
    remainingTokens: totalTokens,
    startPriceUsd: null,
    round: 0,
    status: "running",
    updatedAt: "",
  });
}

export function setStatus(status: Status): State | null {
  const s = loadState();
  if (!s) return null;
  s.status = status;
  return saveState(s);
}
