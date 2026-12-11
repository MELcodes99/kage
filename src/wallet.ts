import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { connection, loadAgent } from "./executor.js";

export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const MEMO_PROGRAM = new PublicKey("Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH");

// Token program that owns this mint (classic SPL or Token-2022)
export async function tokenProgramOf(mint: PublicKey): Promise<PublicKey> {
  const info = await connection.getAccountInfo(mint);
  if (!info) throw new Error(`Mint ${mint.toBase58()} not found`);
  return info.owner;
}

export async function ata(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey): Promise<PublicKey> {
  const [addr] = await PublicKey.findProgramAddress([owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], ATA_PROGRAM);
  return addr;
}

export function createAtaIdempotentIx(payer: PublicKey, account: PublicKey, owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

export function transferCheckedIx(source: PublicKey, mint: PublicKey, dest: PublicKey, authority: PublicKey, amountRaw: bigint, decimals: number, tokenProgram: PublicKey) {
  const data = Buffer.alloc(10);
  data.writeUInt8(12, 0);
  data.writeBigUInt64LE(amountRaw, 1);
  data.writeUInt8(decimals, 9);
  return new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}

export function memoIx(signer: PublicKey, text: string) {
  return new TransactionInstruction({
    programId: MEMO_PROGRAM,
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(text, "utf8"),
  });
}

// Largest token account the wallet holds for this mint: { address, raw amount, decimals }
export async function largestTokenAccount(owner: PublicKey, mint: PublicKey) {
  const res = await connection.getParsedTokenAccountsByOwner(owner, { mint });
  let best: { address: PublicKey; raw: bigint; decimals: number } | null = null;
  for (const a of res.value) {
    const t = a.account.data.parsed.info.tokenAmount;
    const raw = BigInt(t.amount);
    if (!best || raw > best.raw) best = { address: a.pubkey, raw, decimals: Number(t.decimals) };
  }
  return best;
}

// Unsigned deposit transaction: owner -> Kage agent wallet, tagged with the mission id
export async function buildDepositTx(ownerStr: string, mintStr: string, amount: number, missionId: string) {
  const owner = new PublicKey(ownerStr);
  const mint = new PublicKey(mintStr);
  const agent = (await loadAgent()).publicKey;
  const tokenProgram = await tokenProgramOf(mint);
  const src = await largestTokenAccount(owner, mint);
  if (!src) throw new Error("This wallet holds none of that token");
  const raw = BigInt(Math.floor(amount * 10 ** src.decimals));
  if (raw > src.raw) throw new Error(`Not enough tokens: wallet holds ${Number(src.raw) / 10 ** src.decimals}`);
  const dest = await ata(agent, mint, tokenProgram);

  const { blockhash } = await connection.getLatestBlockhash();
  const tx = new Transaction({ feePayer: owner, recentBlockhash: blockhash })
    .add(createAtaIdempotentIx(owner, dest, agent, mint, tokenProgram))
    .add(transferCheckedIx(src.address, mint, dest, owner, raw, src.decimals, tokenProgram))
    .add(memoIx(owner, `kage:mission:${missionId}`));
  const bytes = await tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  return { transaction: Buffer.from(bytes).toString("base64"), agent: agent.toBase58() };
}

// Check onchain that the owner signed the deposit and the agent received the tokens
export async function verifyDeposit(signature: string, ownerStr: string, mintStr: string, amount: number, missionId: string) {
  const agent = (await loadAgent()).publicKey.toBase58();
  let tx = null;
  for (let i = 0; i < 15 && !tx; i++) {
    tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!tx || tx.meta?.err) throw new Error("Deposit transaction not found or failed");
  const payer = tx.transaction.message.getAccountKeys().get(0)?.toBase58();
  if (payer !== ownerStr) throw new Error("Deposit was not signed by the mission owner");
  const logs = tx.meta?.logMessages ?? [];
  if (!logs.some((l) => l.includes(`kage:mission:${missionId}`))) throw new Error("Deposit memo does not match this mission");
  const bal = (arr: any[] | null | undefined) =>
    (arr ?? []).filter((b) => b.owner === agent && b.mint === mintStr).reduce((s, b) => s + Number(b.uiTokenAmount.uiAmount ?? 0), 0);
  const received = bal(tx.meta?.postTokenBalances) - bal(tx.meta?.preTokenBalances);
  if (received < amount * 0.999) throw new Error(`Agent received ${received}, expected ${amount}`);
  return received;
}

// Send everything the agent holds of these mints back to the owner (live mode, on finish or abort)
export async function payout(ownerStr: string, mints: string[]): Promise<string[]> {
  const agentKp = await loadAgent();
  const agent = agentKp.publicKey;
  const owner = new PublicKey(ownerStr);
  const sigs: string[] = [];
  for (const m of mints) {
    const mint = new PublicKey(m);
    const src = await largestTokenAccount(agent, mint);
    if (!src || src.raw === 0n) continue;
    const tokenProgram = await tokenProgramOf(mint);
    const dest = await ata(owner, mint, tokenProgram);
    const { blockhash } = await connection.getLatestBlockhash();
    const tx = new Transaction({ feePayer: agent, recentBlockhash: blockhash })
      .add(createAtaIdempotentIx(agent, dest, owner, mint, tokenProgram))
      .add(transferCheckedIx(src.address, mint, dest, agent, src.raw, src.decimals, tokenProgram))
      .add(memoIx(agent, "kage:payout"));
    await tx.sign(agentKp);
    const sig = await connection.sendRawTransaction(await tx.serialize());
    await connection.confirmTransaction(sig, "confirmed");
    sigs.push(sig);
  }
  return sigs;
}
