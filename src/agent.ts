import "dotenv/config";
import { getToken, getTokenPools, type Source } from "./coingecko.js";
import { plan, viewPools, poolPrice } from "./planner.js";
import { checkQuote } from "./guard.js";
import { execute, loadAgent, tokenBalance } from "./executor.js";
import { scan } from "./radar.js";
import { record } from "./ledger.js";
import { notify } from "./notify.js";
import { loadState, saveState, type State } from "./state.js";
import { cfg, missionFromEnv, startMission, loadMission, saveMission } from "./mission.js";
import { payout } from "./wallet.js";

const args = process.argv.slice(2);
const ONCE = args.includes("--once");
const RESET = args.includes("--reset");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

async function runRound(s: State): Promise<State> {
  const c = cfg();
  s.round += 1;

  const [tok, quoteTok, pools] = await Promise.all([getToken(c.mint), getToken(c.quoteMint), getTokenPools(c.mint)]);
  const a = tok.data.data.attributes;
  const b = quoteTok.data.data.attributes;
  const price = poolPrice(pools.data.data, c.mint) ?? Number(a.price_usd);
  const outPrice = Number(b.price_usd);
  const symbol = a.symbol ?? "TOKEN";
  const baseSources: Source[] = [tok.source, quoteTok.source, pools.source];

  // 1. stop rule
  if (s.startPriceUsd === null) s.startPriceUsd = price;
  const dropPct = ((s.startPriceUsd - price) / s.startPriceUsd) * 100;
  if (dropPct >= c.stopDropPct) {
    s.status = "stopped";
    const reasons = [`Price fell ${dropPct.toFixed(1)}% since start ($${s.startPriceUsd} -> $${price}), above the ${c.stopDropPct}% stop. Stopped to avoid selling into a crash. Owner can resume or abort.`];
    record({ round: s.round, action: "stopped", mode: c.mode, reasons, sources: baseSources });
    await notify(`Kage stopped: ${symbol} fell ${dropPct.toFixed(1)}% since start.`);
    return saveState(s);
  }

  // 2. radar on the deepest pool
  const best = viewPools(pools.data.data, c.maxImpactBps)[0];
  const radar = best ? await scan(c.mint, best.address) : { urgency: 1, reasons: ["No pool to scan"], sources: [] };

  // 3. plan
  let remaining = s.remainingTokens;
  if (c.mode === "live") {
    const bal = await tokenBalance((await loadAgent()).publicKey, c.mint);
    remaining = Math.min(remaining, bal);
    if (bal <= 0) {
      record({ round: s.round, action: "error", mode: c.mode, reasons: ["Agent wallet holds none of this token"], sources: baseSources });
      return saveState(s);
    }
  }

  const d = plan({
    pools: pools.data.data,
    poolsSource: pools.source,
    priceUsd: price,
    priceSource: tok.source,
    remainingTokens: remaining,
    deadline: new Date(c.deadline),
    now: new Date(),
    pollSeconds: c.pollSeconds,
    maxImpactBps: c.maxImpactBps,
    urgency: radar.urgency,
    minSellUsd: c.minSellUsd,
  });
  const sources = [...baseSources, ...radar.sources];

  if (d.action === "done") {
    s.status = "done";
    record({ round: s.round, action: "done", mode: c.mode, reasons: d.reasons, sources });
    await notify(`Kage mission complete: all ${symbol} sold.`);
    return saveState(s);
  }
  if (d.action === "wait") {
    record({ round: s.round, action: "wait", mode: c.mode, urgency: radar.urgency, reasons: [...radar.reasons, ...d.reasons], sources });
    return saveState(s);
  }

  // 4. guard, with self-correction: if Jupiter's real impact is above the limit,
  // shrink the sale to fit and re-quote (up to 3 tries) instead of failing the round
  const guardArgs = {
    inputMint: c.mint,
    outputMint: c.quoteMint,
    inDecimals: Number(a.decimals),
    outDecimals: Number(b.decimals),
    marketPriceUsd: price,
    outPriceUsd: outPrice,
    priceSources: [tok.source, quoteTok.source],
    maxGapBps: c.maxGapBps,
    maxImpactBps: c.maxImpactBps,
  };
  let sellTokens = d.sellTokens;
  let sellUsd = d.sellUsd;
  const resizeNotes: string[] = [];
  let g = await checkQuote({ ...guardArgs, sellTokens });
  for (let attempt = 1; attempt <= 3 && !g.ok; attempt++) {
    const impactOnly = g.gapBps <= c.maxGapBps && g.jupImpactBps > c.maxImpactBps;
    if (!impactOnly) break;
    const factor = Math.max(0.2, (c.maxImpactBps / g.jupImpactBps) * 0.85);
    const nextUsd = sellUsd * factor;
    if (nextUsd < c.minSellUsd) break;
    resizeNotes.push(`Self-correct #${attempt}: real impact ${g.jupImpactBps.toFixed(0)} bps > ${c.maxImpactBps} limit, resized $${sellUsd.toFixed(2)} -> $${nextUsd.toFixed(2)}`);
    sellUsd = nextUsd;
    sellTokens = sellUsd / price;
    g = await checkQuote({ ...guardArgs, sellTokens });
  }
  if (!g.ok) {
    record({ round: s.round, action: "blocked", mode: c.mode, sellTokens, sellUsd, pool: d.pool?.address, urgency: radar.urgency, reasons: [...radar.reasons, ...d.reasons, ...resizeNotes, ...g.reasons], sources });
    await notify(`Kage blocked a ${symbol} sale: gap ${g.gapBps.toFixed(0)} bps, impact ${g.jupImpactBps.toFixed(0)} bps.`);
    return saveState(s);
  }

  // 5. execute
  const ex = await execute(g.quote, c.mode);
  const soldTokens = Number(g.quote.inAmount) / 10 ** Number(a.decimals);
  const receivedUsd = (Number(ex.outAmountRaw) / 10 ** Number(b.decimals)) * outPrice;
  s.remainingTokens = Math.max(0, s.remainingTokens - soldTokens);
  if (s.remainingTokens * price < 0.01) s.remainingTokens = 0;

  record({
    round: s.round,
    action: "sell",
    mode: c.mode,
    sellTokens: soldTokens,
    sellUsd,
    receivedUsd,
    pool: d.pool?.address,
    signature: ex.signature,
    urgency: radar.urgency,
    reasons: [...radar.reasons, ...d.reasons, ...resizeNotes, ...g.reasons, ...ex.reasons],
    sources,
  });

  const pctLeft = (s.remainingTokens / s.totalTokens) * 100;
  await notify(
    `Kage sold ${short(soldTokens)} ${symbol} for $${receivedUsd.toFixed(2)} (${c.mode}).\n` +
      `Gap vs market: ${g.gapBps.toFixed(1)} bps. Urgency x${radar.urgency}.\n` +
      `Left: ${short(s.remainingTokens)} ${symbol} (${pctLeft.toFixed(1)}%)` +
      (ex.signature ? `\nhttps://solscan.io/tx/${ex.signature}` : "")
  );

  if (s.remainingTokens === 0) s.status = "done";
  return saveState(s);
}

// Live mode: when a mission ends (done or aborted), send USDC and leftover tokens back to the owner
async function settle(s: State) {
  const m = loadMission();
  if (!m || m.mode !== "live" || m.paidOut || !["done", "cancelled"].includes(s.status)) return;
  try {
    const sigs = await payout(m.owner, [m.quoteMint, m.mint]);
    m.paidOut = true;
    m.payoutSignatures = sigs;
    saveMission(m);
    record({ round: s.round, action: "done", mode: m.mode, reasons: [`Payout to owner ${m.owner}: ${sigs.length} transfer(s)`, ...sigs.map((x) => `https://solscan.io/tx/${x}`)], sources: [] });
    await notify(`Kage paid out to the owner: ${sigs.length} transfer(s).`);
  } catch (e: any) {
    record({ round: s.round, action: "error", mode: m.mode, reasons: [`Payout failed, will retry: ${e.message}`], sources: [] });
  }
}

export async function agentLoop() {
  if (RESET) await startMission(missionFromEnv());

  let lastIdle = "";
  while (true) {
    const s = loadState();
    if (s && s.status === "running") {
      try {
        const next = await runRound(s);
        console.log(`[kage] round ${next.round}: ${short(next.remainingTokens)} left, status ${next.status}`);
        await settle(next);
      } catch (e: any) {
        record({ round: s.round, action: "error", mode: cfg().mode, reasons: [String(e.message ?? e)], sources: [] });
        console.error("[kage] round error:", e.message ?? e);
      }
    } else {
      if (s) await settle(s);
      const idle = s ? `mission ${s.status}` : "no mission";
      if (idle !== lastIdle) console.log(`[kage] ${idle}, waiting for a new mission`);
      lastIdle = idle;
      if (ONCE) break;
      await sleep(5000);
      continue;
    }
    if (ONCE) break;
    await sleep(cfg().pollSeconds * 1000);
  }
}

if (process.argv[1]?.includes("agent")) agentLoop();
