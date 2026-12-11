import express, { type Express } from "express";
import { loadState } from "./state.js";
import { readAll, totals } from "./ledger.js";
import { loadBenchmark, kageScore } from "./compare.js";
import { cfg } from "./mission.js";

export function mountDashboard(app: Express) {
  app.use(express.static("public"));
  app.get("/api/dashboard", (_req, res) => {
    const m = cfg();
    res.json({
      mode: m.mode,
      liveEnabled: process.env.LIVE_ENABLED === "true",
      state: loadState(),
      totals: totals(),
      benchmark: loadBenchmark(),
      score: kageScore(),
      plan: {
        id: m.id,
        mint: m.mint,
        quote: m.quoteMint,
        maxImpactBps: m.maxImpactBps,
        maxGapBps: m.maxGapBps,
        stopDropPct: m.stopDropPct,
        deadline: m.deadline,
        pollSeconds: m.pollSeconds,
        owner: m.owner,
        depositSignature: m.depositSignature,
        payoutSignatures: m.payoutSignatures,
        publicUrl: process.env.PUBLIC_URL,
      },
      entries: readAll().slice(-100),
    });
  });
}
