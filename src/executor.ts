import "dotenv/config";
import { readFileSync, existsSync } from "node:fs";
import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";

const JUP = process.env.JUPITER_BASE ?? "https://lite-api.jup.ag/swap/v1";
const RPC = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
export const MODE = (process.env.MODE ?? "sim") as "sim" | "live";
export const connection = new Connection(RPC, "confirmed");

export async function loadAgent(): Promise<Keypair> {
  // On a host like Render, pass the key as a secret env var (the JSON array from agent.keypair.json)
  if (process.env.AGENT_SECRET_KEY) return await Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.AGENT_SECRET_KEY)));
  const path = process.env.AGENT_KEYPAIR_PATH ?? "./agent.keypair.json";
  if (!existsSync(path)) throw new Error(`Agent keypair not found at ${path}. Run the keygen step first.`);
  const secret = Uint8Array.from(JSON.parse(readFileSync(path, "utf8")));
  return await Keypair.fromSecretKey(secret);
}

export async function tokenBalance(owner: PublicKey, mint: string): Promise<number> {
  const res = await connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(mint) });
  return res.value.reduce((s, a) => s + Number(a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
}

export type ExecResult = {
  mode: "sim" | "live";
  signature?: string;
  outAmountRaw: string;
  reasons: string[];
};

export async function execute(quote: any, mode: "sim" | "live" = MODE): Promise<ExecResult> {
  if (mode === "sim") {
    return {
      mode: "sim",
      outAmountRaw: quote.outAmount,
      reasons: ["SIM: swap not sent, result taken from the live Jupiter quote"],
    };
  }

  const agent = await loadAgent();
  const res = await fetch(`${JUP}/swap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: agent.publicKey.toBase58(),
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: "auto",
    }),
  });
  if (!res.ok) throw new Error(`Jupiter swap ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const { swapTransaction } = (await res.json()) as { swapTransaction: string };

  const tx = VersionedTransaction.deserialize(Buffer.from(swapTransaction, "base64"));
  await tx.sign([agent]);
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });

  const latest = await connection.getLatestBlockhash();
  const conf = await connection.confirmTransaction({ signature, ...latest }, "confirmed");
  if (conf.value.err) throw new Error(`Swap failed onchain: ${JSON.stringify(conf.value.err)} (${signature})`);

  return {
    mode: "live",
    signature,
    outAmountRaw: quote.outAmount,
    reasons: [`LIVE: swap confirmed, https://solscan.io/tx/${signature}`],
  };
}
