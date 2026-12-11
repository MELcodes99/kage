import "dotenv/config";
import { existsSync, writeFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";

const path = process.env.AGENT_KEYPAIR_PATH ?? "./agent.keypair.json";

if (existsSync(path)) {
  console.log(`Agent wallet already exists at ${path}. Not overwriting.`);
  process.exit(0);
}

const kp = await Keypair.generate();
writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
console.log(`Agent wallet created at ${path}`);
console.log(`Address: ${kp.publicKey.toBase58()}`);
console.log("Fund it with a little SOL for fees and the tokens Kage should sell. Never commit this file.");
