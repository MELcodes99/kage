import type { Express } from "express";
import { PublicKey } from "@solana/web3.js";
import { getToken, getTokenPools, getTokensMulti } from "./coingecko.js";
import { poolPrice, viewPools } from "./planner.js";
import { getQuote } from "./guard.js";
import { loadAgent, connection } from "./executor.js";
import { loadState } from "./state.js";
import { cfg, newId, startMission, loadMission, type Mission } from "./mission.js";
import { buildDepositTx, verifyDeposit, largestTokenAccount } from "./wallet.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const pending = new Map<string, { mission: Mission; expires: number }>();
const LIVE_ENABLED = process.env.LIVE_ENABLED === "true";
const MAX_LIVE_USD = Number(process.env.MAX_LIVE_USD ?? 50);

function readParams(body: any, mode: "sim" | "live"): Mission {
  const owner = String(body.owner ?? "");
  const mint = String(body.mint ?? "").trim();
  const amount = Number(body.amount);
  const hours = Number(body.hours ?? 1);
  if (!mint) throw new Error("Token mint is required");
  new PublicKey(mint);
  if (mint === USDC) throw new Error("Kage sells a token for USDC, so USDC itself cannot be the token. Paste the mint of the token you want to exit.");
  if (owner) new PublicKey(owner);
  if (!(amount > 0)) throw new Error("Amount must be above zero");
  if (!(hours > 0 && hours <= 24 * 14)) throw new Error("Deadline must be between a few minutes and 14 days");
  const maxImpactBps = Math.round(Number(body.maxImpactPct ?? 1.5) * 100);
  const stopDropPct = Number(body.stopDropPct ?? 20);
  if (!(maxImpactBps >= 10 && maxImpactBps <= 1000)) throw new Error("Max impact must be between 0.1% and 10%");
  if (!(stopDropPct >= 1 && stopDropPct <= 90)) throw new Error("Stop-loss must be between 1% and 90%");
  return {
    id: newId(),
    owner: owner || (process.env.OWNER_PUBKEY ?? ""),
    mint,
    quoteMint: USDC,
    totalTokens: amount,
    maxImpactBps,
    maxGapBps: Number(process.env.MAX_QUOTE_GAP_BPS ?? 300),
    stopDropPct,
    deadline: new Date(Date.now() + hours * 3600_000).toISOString(),
    pollSeconds: Math.max(30, Math.min(600, Math.round((hours * 3600) / 60))),
    minSellUsd: Number(process.env.MIN_SELL_USD ?? 5),
    mode,
    createdAt: new Date().toISOString(),
  };
}

// A live mission holds real funds: nothing may replace it until it is finished and paid out.
// Sim missions hold nothing, so a new deploy can replace them.
function busy(): string | null {
  const s = loadState();
  const m = loadMission();
  if (!m || m.mode !== "live") return null;
  const active = s && (s.status === "running" || s.status === "paused" || s.status === "stopped");
  if (active) return "A live mission is running. Abort it or wait for it to finish first.";
  if (!m.paidOut) return "The last live mission is still paying out. Try again in a minute.";
  return null;
}

export function mountMissions(app: Express) {
  // Preview: token, liquidity, what dumping would cost, owner's balance
  app.get("/api/mission/preview", async (req, res) => {
    try {
      const mint = String(req.query.mint ?? "").trim();
      const amount = Number(req.query.amount ?? 0);
      const owner = String(req.query.owner ?? "");
      new PublicKey(mint);
      if (mint === USDC) throw new Error("Kage sells a token for USDC, so USDC itself cannot be the token. Paste the mint of the token you want to exit.");
      const [t, pl] = await Promise.all([getToken(mint), getTokenPools(mint)]);
      const a = t.data.data.attributes;
      const price = poolPrice(pl.data.data, mint) ?? Number(a.price_usd);
      const views = viewPools(pl.data.data, 150);
      const liquidity = views.reduce((s, v) => s + v.reserveUsd, 0);
      let balance: number | null = null;
      if (owner) {
        const acc = await largestTokenAccount(new PublicKey(owner), new PublicKey(mint)).catch(() => null);
        balance = acc ? Number(acc.raw) / 10 ** acc.decimals : 0;
      }
      let dump = null;
      if (amount > 0) {
        const q = await getQuote(mint, USDC, BigInt(Math.floor(amount * 10 ** Number(a.decimals))), 5000);
        const got = Number(q.outAmount) / 1e6;
        const value = amount * price;
        dump = { valueUsd: value, receivedUsd: got, lossPct: ((value - got) / value) * 100, impactBps: Number(q.priceImpactPct ?? 0) * 10_000 };
      }
      res.json({
        mode: cfg().mode,
        liveEnabled: LIVE_ENABLED,
        maxLiveUsd: MAX_LIVE_USD,
        symbol: a.symbol,
        name: a.name,
        priceUsd: price,
        liquidityUsd: liquidity,
        deepestPool: views[0] ?? null,
        balance,
        dump,
        sources: [t.source, pl.source],
      });
    } catch (e: any) {
      res.status(400).json({ error: String(e.message ?? e) });
    }
  });

  // Sim mode: deploy straight away, no deposit (real market data, no real swaps)
  app.post("/api/mission/deploy-sim", async (req, res) => {
    try {
      const b = busy();
      if (b) return res.status(409).json({ error: b });
      const m = await startMission(readParams(req.body, "sim"));
      res.json({ ok: true, mission: m });
    } catch (e: any) {
      res.status(400).json({ error: String(e.message ?? e) });
    }
  });

  // Live mode step 1: build the deposit transaction for the owner's wallet to sign
  app.post("/api/mission/deposit", async (req, res) => {
    try {
      if (!LIVE_ENABLED) return res.status(403).json({ error: "Live missions are disabled on this server. Use simulation." });
      const b = busy();
      if (b) return res.status(409).json({ error: b });
      for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
      if (pending.size > 0) return res.status(409).json({ error: "Another live deposit is being signed right now. Try again in a few minutes." });
      if (!req.body.owner) throw new Error("Connect your wallet first");
      const m = readParams(req.body, "live");
      const [t, pl] = await Promise.all([getToken(m.mint), getTokenPools(m.mint)]);
      const price = poolPrice(pl.data.data, m.mint) ?? Number(t.data.data.attributes.price_usd);
      const value = m.totalTokens * price;
      if (value > MAX_LIVE_USD) throw new Error(`Live missions are capped at $${MAX_LIVE_USD} on this server (this bag is $${value.toFixed(2)}).`);
      if (value < 1) throw new Error("Live bag is under $1, too small to cover fees.");
      const { transaction, agent } = await buildDepositTx(m.owner, m.mint, m.totalTokens, m.id);
      pending.set(m.id, { mission: m, expires: Date.now() + 10 * 60_000 });
      res.json({ missionId: m.id, transaction, agent });
    } catch (e: any) {
      res.status(400).json({ error: String(e.message ?? e) });
    }
  });

  // Live mode step 2: verify the signed deposit onchain, then deploy
  app.post("/api/mission/confirm", async (req, res) => {
    try {
      const id = String(req.body.missionId ?? "");
      const p = pending.get(id);
      if (!p || p.expires < Date.now()) throw new Error("Mission request expired. Start again.");
      const received = await verifyDeposit(String(req.body.signature ?? ""), p.mission.owner, p.mission.mint, p.mission.totalTokens, id);
      pending.delete(id);
      p.mission.depositSignature = String(req.body.signature);
      p.mission.totalTokens = received;
      const m = await startMission(p.mission);
      res.json({ ok: true, mission: m });
    } catch (e: any) {
      res.status(400).json({ error: String(e.message ?? e) });
    }
  });

  // Tokens in the connected wallet, priced and labelled with CoinGecko onchain data
  app.get("/api/wallet/tokens", async (req, res) => {
    try {
      const owner = new PublicKey(String(req.query.owner ?? ""));
      const programs = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
      const held = new Map<string, number>();
      for (const pid of programs) {
        const r = await connection.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(pid) });
        for (const a of r.value) {
          const info = a.account.data.parsed.info;
          const amt = Number(info.tokenAmount.amount) / 10 ** Number(info.tokenAmount.decimals);
          if (amt > 0 && info.mint !== USDC) held.set(info.mint, (held.get(info.mint) ?? 0) + amt);
        }
      }
      const mints = [...held.keys()];
      const meta = new Map<string, any>();
      for (let i = 0; i < mints.length; i += 30) {
        try {
          const r = await getTokensMulti(mints.slice(i, i + 30));
          for (const t of r.data?.data ?? []) meta.set(t.attributes.address, t.attributes);
        } catch {}
      }
      const tokens = mints
        .map((mint) => {
          const m = meta.get(mint);
          const amount = held.get(mint)!;
          const priceUsd = m?.price_usd ? Number(m.price_usd) : null;
          return {
            mint,
            symbol: m?.symbol ?? mint.slice(0, 4) + "…",
            name: m?.name ?? "Unknown token",
            image: m?.image_url && m.image_url !== "missing.png" ? m.image_url : null,
            amount,
            priceUsd,
            valueUsd: priceUsd ? amount * priceUsd : 0,
            listed: !!m,
          };
        })
        .sort((a, b) => b.valueUsd - a.valueUsd);
      res.json({ tokens, source: "CoinGecko onchain /tokens/multi" });
    } catch (e: any) {
      res.status(400).json({ error: String(e.message ?? e) });
    }
  });

  // Wallet rejected or closed before signing: free the deposit slot
  app.post("/api/mission/cancel-pending", (req, res) => {
    pending.delete(String(req.body.missionId ?? ""));
    res.json({ ok: true });
  });

  app.get("/api/agent", async (_req, res) => {
    let agent = "";
    try { agent = (await loadAgent()).publicKey.toBase58(); } catch {}
    res.json({ mode: cfg().mode, liveEnabled: LIVE_ENABLED, maxLiveUsd: MAX_LIVE_USD, agent, mission: cfg() });
  });
}
