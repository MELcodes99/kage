import "dotenv/config";
import express from "express";
import { randomBytes } from "node:crypto";
import { PublicKey, Transaction } from "@solana/web3.js";
import { connection, MODE } from "./executor.js";
import { loadState, setStatus } from "./state.js";
import { mountDashboard } from "./dashboard.js";
import { mountMissions } from "./missionRoutes.js";
import { cfg } from "./mission.js";
import { memoIx } from "./wallet.js";

const PORT = Number(process.env.PORT ?? 3000);
const PUBLIC_URL = (process.env.PUBLIC_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
const CMDS = ["pause", "resume", "cancel"] as const;
type Cmd = (typeof CMDS)[number];
const LABELS: Record<Cmd, string> = { pause: "Pause", resume: "Resume", cancel: "Abort mission" };
const ownerKey = () => new PublicKey(cfg().owner || process.env.OWNER_PUBKEY!);

const app = express();
app.use(express.json());

// Blink CORS + spec headers
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Action-Version, X-Blockchain-Ids");
  res.setHeader("Access-Control-Expose-Headers", "X-Action-Version, X-Blockchain-Ids");
  res.setHeader("X-Action-Version", "2.4");
  res.setHeader("X-Blockchain-Ids", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

mountDashboard(app);
mountMissions(app);

// one-time codes: nonce -> { cmd, expires }
const nonces = new Map<string, { cmd: Cmd; expires: number }>();

app.get("/actions.json", (_req, res) => {
  res.json({ rules: [{ pathPattern: "/api/actions/**", apiPath: "/api/actions/**" }] });
});

app.get("/api/actions/control", (_req, res) => {
  const s = loadState();
  const m = cfg();
  const left = s ? `${Math.round((s.remainingTokens / s.totalTokens) * 100)}% left` : "no mission";
  res.json({
    type: "action",
    icon: `${PUBLIC_URL}/icon.svg`,
    title: `Kage · mission ${m.symbol ?? ""}`.trim(),
    description: `Status: ${s?.status ?? "none"} (${left}, ${MODE}). Only the mission owner can change this. Market data: CoinGecko.`,
    label: "Control",
    links: {
      actions: CMDS.map((c) => ({ type: "transaction", label: LABELS[c], href: `/api/actions/control?cmd=${c}` })),
    },
  });
});

app.post("/api/actions/control", async (req, res) => {
  try {
    const cmd = req.query.cmd as Cmd;
    if (!CMDS.includes(cmd)) return res.status(400).json({ message: "Unknown command" });
    const account = new PublicKey(req.body?.account);
    if (!account.equals(ownerKey())) return res.status(403).json({ message: "Only the mission owner can control this Kage" });

    const nonce = randomBytes(6).toString("hex");
    nonces.set(nonce, { cmd, expires: Date.now() + 5 * 60_000 });
    const { blockhash } = await connection.getLatestBlockhash();
    const tx = new Transaction({ feePayer: account, recentBlockhash: blockhash }).add(memoIx(account, `kage:${cmd}:${nonce}`));

    res.json({
      type: "transaction",
      transaction: Buffer.from(await tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64"),
      message: `Sign to ${LABELS[cmd].toLowerCase()}`,
      links: { next: { type: "post", href: `/api/actions/confirm?nonce=${nonce}` } },
    });
  } catch (e: any) {
    res.status(400).json({ message: String(e.message ?? e) });
  }
});

app.post("/api/actions/confirm", async (req, res) => {
  try {
    const nonce = String(req.query.nonce ?? "");
    const entry = nonces.get(nonce);
    if (!entry || entry.expires < Date.now()) return res.status(400).json({ message: "Code expired or already used" });
    const signature = String(req.body?.signature ?? "");

    let tx = null;
    for (let i = 0; i < 10 && !tx; i++) {
      tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!tx) await new Promise((r) => setTimeout(r, 1500));
    }
    if (!tx || tx.meta?.err) return res.status(400).json({ message: "Transaction not found or failed" });

    const signer = tx.transaction.message.getAccountKeys().get(0);
    const memo = `kage:${entry.cmd}:${nonce}`;
    const logs = tx.meta?.logMessages ?? [];
    if (!signer?.equals(ownerKey()) || !logs.some((l) => l.includes(memo))) {
      return res.status(403).json({ message: "Signature does not prove ownership" });
    }

    nonces.delete(nonce);
    const status = entry.cmd === "pause" ? "paused" : entry.cmd === "resume" ? "running" : "cancelled";
    setStatus(status);

    res.json({
      type: "completed",
      icon: `${PUBLIC_URL}/icon.svg`,
      title: "Kage · mission control",
      description: `Done. Mission is now ${status}. Proof: https://solscan.io/tx/${signature}`,
      label: status,
    });
  } catch (e: any) {
    res.status(400).json({ message: String(e.message ?? e) });
  }
});

export function startServer() {
  app.listen(PORT, () => console.log(`[kage] server on ${PUBLIC_URL} (dashboard /, blink /api/actions/control)`));
}

if (process.argv[1]?.includes("server")) startServer();
