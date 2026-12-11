import "dotenv/config";
import { runBenchmark } from "./compare.js";

const amount = Number(process.argv[2] ?? process.env.SELL_AMOUNT);
const b = await runBenchmark(process.env.TOKEN_MINT!, process.env.QUOTE_MINT!, amount);
console.log(`Dumping ${amount.toLocaleString()} ${b.symbol} at once:`);
console.log(`  market value $${b.marketValueUsd.toFixed(2)}, would receive $${b.dumpReceivedUsd.toFixed(2)}`);
console.log(`  loss ${b.dumpLossPct.toFixed(2)}% (Jupiter impact ${b.jupImpactBps.toFixed(0)} bps)`);
