<p align="center">
  <img src="assets/kage-wordmark.svg" alt="Kage" width="560">
</p>

<h3 align="center">影 Kage: the autonomous exit agent for Solana</h3>
<p align="center">Sell a large token position without crashing its price. Every decision is sized, checked and logged from live CoinGecko onchain data.</p>

<p align="center">
  <a href="https://kage-no6r.onrender.com"><b>Live app</b></a> ·
  <a href="#demo-video"><b>Demo video</b></a> ·
  <a href="#quick-start-run-it-in-5-minutes"><b>Run it locally</b></a> ·
  Track: <b>AI Agents</b> (CoinGecko API × Superteam Solana Hackathon, Dec 2026)
</p>

---

## TL;DR for judges

| Judging criterion | How Kage answers it |
|---|---|
| **Usefulness:** a real problem for a specific user | Holders of thin-liquidity Solana tokens lose 6 to 14% when they sell a bag in one swap. Kage splits the exit into sales that each stay under a price-impact limit the user sets. Users: traders with large long-tail bags, token teams and DAOs selling treasury, small funds. |
| **CoinGecko data at work** | CoinGecko onchain data decides **every** action: the price (liquidity-weighted across pools), how much each pool can absorb, sell pressure from recent trades, top-holder moves, the dump baseline and the wallet token list. 6 CoinGecko endpoints, each tied to a specific decision (see [How CoinGecko API is used](#how-coingecko-api-is-used)). |
| **Execution:** works end to end, runnable from the README | One `npm start` runs the agent and the dashboard. Simulation mode needs only a CoinGecko key and uses real market data and real Jupiter quotes. A live mainnet run (deposit, Jupiter swap, automatic payout) is documented in [Results](#results). |
| **Solana integration** | Wallet connect, a deposit signed by the user, real Jupiter swaps signed by the agent wallet, automatic SPL payouts, memo-signed owner control verified onchain, and Solana Actions / Blink endpoints. |
| **Design and demo** | A live dashboard (light and dark, mobile) with a 3-step mission flow: **Connect → New Mission → Deploy Kage**. |
| **Track lens:** acts reliably on its own, grounded in data | After one deploy, Kage runs unattended: it sizes, re-quotes, **self-corrects** oversized sales, **refuses** bad quotes, **auto-stops** in a crash and **pays the owner out**. Every decision is logged with the exact CoinGecko endpoints and timestamps behind it. |

---

## The problem

Price impact is a hidden tax on selling. On Solana's long tail, pools are thin: a bag that looks like $3,000 in a wallet can't be turned into $3,000 of USDC in one swap.

We measured it with **real data**. Kage's `scout` script reads trending Solana pools from CoinGecko and asks Jupiter what a single $3,000 sale would return (10 Dec 2026):

| Token | Pool liquidity (CoinGecko) | Loss from selling $3,000 at once (Jupiter quote) |
|---|---|---|
| bob | $41,269 | **13.87%** |
| QEPE | $80,420 | **7.47%** |
| PINO | $90,794 | **6.04%** |
| Punch | $139,229 | **4.28%** |
| SI | $448,082 | **2.79%** |

On top of the money lost, a visible dump scares other holders and can start a sell-off. Splitting the sale by hand means watching charts for hours and guessing safe sizes. Jupiter's recurring orders split by **time**, not by **liquidity**, so they don't react when the pool gets thinner or when large holders start selling.

**Who has this problem:**
- Traders holding a large position in a thin token
- Token teams and DAOs that need to sell treasury tokens to fund runway without hurting their own chart
- Small funds and airdrop recipients leaving long-tail positions

## What Kage does

You give Kage a **mission**: which token, how much, a deadline, the maximum price impact per sale and an auto-stop level. Kage then runs the exit on its own:

1. **Connect:** Phantom, Solflare or Backpack. Kage lists the tokens in your wallet, labelled and priced with CoinGecko.
2. **New Mission:** pick a token. The preview shows the live price, pool liquidity, the deepest pool, the largest sale the pools can take within your limit, the estimated number of sales and what **dumping everything at once would cost**, from a real Jupiter quote.
3. **Deploy Kage:**
   - **Simulation:** real market data and real quotes, no swaps, no deposit. Anyone can try it.
   - **Live:** you sign one deposit to Kage's agent wallet. Kage sells on Jupiter and **sends the USDC and any leftovers back to your wallet** when the mission ends or you abort it.

The dashboard shows progress, the Dump vs Kage comparison, an execution timeline, the agent's signals and a **decision feed where every step can be opened to see the data behind it**.

## How it works

Each round, every `pollSeconds`, the agent runs this loop on its own:

```mermaid
flowchart LR
  A[Read CoinGecko onchain data:<br/>token, pools, trades, top holders] --> B{Stop rule:<br/>price fell more than<br/>the auto-stop level?}
  B -- yes --> S[Auto-stop and alert the owner]
  B -- no --> C[Radar: top-holder moves<br/>and sell pressure set urgency]
  C --> D[Planner: size the sale from<br/>pool liquidity and deadline]
  D --> E[Guard: real Jupiter quote<br/>vs CoinGecko price]
  E -- impact too high --> F[Self-correct: shrink the sale<br/>and re-quote, up to 3 times]
  F --> E
  E -- gap too wide --> X[Refuse the sale and log why]
  E -- passes --> G[Execute: sim or live Jupiter swap]
  G --> H[Ledger: decision plus<br/>CoinGecko sources and timestamps]
  H --> I{Bag sold?}
  I -- yes --> P[Live: pay out USDC and leftovers to the owner]
```

**1. Market price, from CoinGecko.** Kage uses a **liquidity-weighted average of `base_token_price_usd` across every pool where the token is the base token** (`/tokens/{mint}/pools`). In testing, CoinGecko's token-level price could lag the pools by several percent on fast memecoins, while the pool-weighted price matched the market much better.

**2. How much a pool can absorb.** For a constant-product pool whose token side holds `R` dollars, selling `x` dollars moves the price by about `x / (R + x)`. Rearranged for the user's impact limit `p`, the largest safe sale is:

maxSale = R × p / (1 − p) R = reserve_in_usd / 2


With a $77k QEPE pool and a 1.5% limit, that's about $588 per sale.

**3. Planner.** The sale is the smaller of the **liquidity cap** and the **pace needed to finish by the deadline** (multiplied by the radar's urgency), with a minimum sale size so fees stay small. If the **whole remaining bag fits within the cap**, Kage sells it in one go, because splitting would only add fees. That's what happened in the live JUP run.

**4. Radar.** Two signals from CoinGecko adjust urgency:
- **Top holders** (`/tokens/{mint}/top_holders`): if a top wallet cuts its position by 5% or more since the last round, urgency doubles, so Kage gets out before the big seller does.
- **Sell pressure** (`/pools/{pool}/trades`): if recent sells are more than twice the buys in the deepest pool, urgency rises 1.5×.

**5. Guard.** Before every swap, Kage gets a real Jupiter quote and compares the price it implies with CoinGecko's market price:
- **Gap over the limit (default 3%):** the sale is **refused** and logged, since it points to a bad route, a stale price or a manipulated pool.
- **Price impact over the user's limit:** Kage **self-corrects**. It shrinks the sale in proportion (`size × limit / actualImpact × 0.85`) and re-quotes, up to 3 times. In testing, this turned a blocked $462 sale into a passing $140 sale at 147 bps impact.

**6. Stop rule.** If the price falls by more than the auto-stop level since the mission started, Kage stops instead of selling into a crash. The owner can resume or abort.

**7. Payout (live).** When the mission completes or is aborted, Kage transfers the USDC proceeds and any unsold tokens back to the owner's wallet, and logs the Solscan links.

## How CoinGecko API is used

All market data comes from the **CoinGecko onchain API** (Analyst plan, `pro-api.coingecko.com/api/v3`, network `solana`). Every call is recorded with its endpoint and timestamp and attached to the decision it fed, so you can open any decision in the feed and see exactly which data produced it.

| Endpoint | What Kage uses it for | Decision it drives | Code |
|---|---|---|---|
| `/onchain/networks/solana/tokens/{mint}` | Token price, decimals, symbol; USDC price for proceeds | Converting sizes to raw amounts; valuing proceeds; fallback price | `src/coingecko.ts`, `src/agent.ts` |
| `/onchain/networks/solana/tokens/{mint}/pools` | `reserve_in_usd` and `base_token_price_usd` for every pool | **Liquidity-weighted market price**, deepest pool, **max safe sale per round**, stop rule, guard reference price, live-mission cap | `src/planner.ts` (`viewPools`, `poolPrice`) |
| `/onchain/networks/solana/pools/{pool}/trades` | Recent buys and sells in the deepest pool | **Sell-pressure urgency** (speeds up when sells exceed 2× buys) | `src/radar.ts` |
| `/onchain/networks/solana/tokens/{mint}/top_holders` | Top holder balances between rounds | **Top-holder urgency** (speeds up when big wallets start selling) | `src/radar.ts` |
| `/onchain/networks/solana/tokens/multi/{mints}` | Symbol, name, logo and price for up to 30 tokens in one call | **Wallet token picker** in New Mission | `src/missionRoutes.ts` |
| `/onchain/networks/solana/trending_pools` | Trending pools and their liquidity | `npm run scout`: finds tokens where dumping is expensive (the table above) | `src/scout.ts` |

**The same yardstick for both numbers.** The dump baseline (one real Jupiter quote for the whole bag, never executed) and Kage's execution cost (what each sale lost against the CoinGecko price at that moment) are measured against the same CoinGecko reference. Market drift during the mission neither flatters nor punishes Kage.

**Attribution.** CoinGecko data is credited wherever it appears: the dashboard footer ("Market data provided by CoinGecko"), every Telegram update and the Blink description.

## How Solana is used

| Feature | Details | Code |
|---|---|---|
| **Wallet connect** | Phantom, Solflare and Backpack in the browser. On mobile, Kage opens inside Phantom's built-in browser. | `public/mission.js` |
| **Wallet token reading** | Reads the owner's SPL and Token-2022 accounts to list tokens to sell | `src/missionRoutes.ts` |
| **Deposit (live)** | Kage builds an unsigned transaction: create the agent's token account (idempotent), `transferChecked` from the owner, and a memo `kage:mission:<id>`. The owner signs it in their wallet. Kage then **verifies onchain** that the owner signed, the memo matches and the agent received the tokens. | `src/wallet.ts` |
| **Swaps** | Jupiter quote and swap API. The agent wallet signs a versioned transaction and Kage confirms it onchain. | `src/executor.ts` |
| **Payout** | `transferChecked` of USDC and leftover tokens from the agent to the owner, with idempotent account creation | `src/wallet.ts` |
| **Owner control** | Pause, Resume and Abort each require the owner to sign a memo `kage:<cmd>:<one-time code>`. Kage verifies the signer and memo onchain before changing anything. Codes expire and work only once. | `src/server.ts` |
| **Solana Actions / Blinks** | `GET` and `POST /api/actions/control` plus `/actions.json` implement the Actions spec, with action chaining for the confirm step. The dashboard buttons use the same endpoints. | `src/server.ts` |

All instruction encodings (associated token account creation and `transferChecked`) were checked byte for byte against the official `@solana/spl-token` library.

## Grounded by design

- **No invented numbers.** Prices, liquidity, trades and holders come from CoinGecko. Quotes and swaps come from Jupiter. The dashboard only displays what the ledger recorded.
- **Every decision is traceable.** `logs/ledger.jsonl` stores, for each round, the action, the reasons in plain language and the list of CoinGecko endpoints with timestamps. The dashboard's decision feed shows the same data.
- **Honest comparisons.** The dump baseline is a real quote, not an estimate.

## Safety and guardrails

- **Hard limits per mission:** max price impact per sale, max gap vs CoinGecko price (3%), auto-stop on a price drop, and a deadline.
- **The agent wallet only does what the mission says.** It holds the deposited tokens and returns everything to the owner when the mission ends or is aborted.
- **Live mode is opt-in per server** (`LIVE_ENABLED`), with a **cap per live mission** (`MAX_LIVE_USD`) and a minimum bag size of $1.
- **A live mission can't be replaced** while it's running, paused, stopped or still paying out, so deposited funds can't be stranded. Only one live deposit can be in signing at a time.
- **Only the mission owner can control it**, verified by an onchain signature, not a password or cookie.
- **No secrets in the repo.** `.env`, the agent keypair and logs are git-ignored. On hosts without files, the agent key is read from the `AGENT_SECRET_KEY` environment variable.

## Results

### Simulation on a thin token (real market data, real Jupiter quotes)

QEPE, a bag of about $2,678, with the deepest pool at about $77,000 (QEPE/WBTC):

| | Loss vs CoinGecko price |
|---|---|
| Dump the whole bag in one swap (real Jupiter quote) | **6.73%** |
| Kage, 16 sales so far, every sale under the 1.5% impact limit | **0.42%** |

In that run, Kage self-corrected oversized sales and refused quotes that were too far below the market.

> **Simulation caveat:** in sim mode, every sale is quoted against the real, current pool, but simulated sales don't move the pool. Real sales push the price down a little until the market refills it, so live results on thin tokens will be somewhat worse than sim. That's why we also ran Kage live.

### Live on mainnet

50 JUP (about $9.56), deposited through the dashboard. JUP's pools hold millions in liquidity, so the whole bag fit in one sale within the limit, and Kage sold it in **one Jupiter swap for $9.60 USDC** (gap −25 bps, impact 15 bps), then **paid the USDC back to the owner automatically**.

<!-- REPLACE the three links below with the real Solscan links from the live run before submitting -->
| Step | Transaction |
|---|---|
| Deposit (owner → agent) | `ADD SOLSCAN LINK` |
| Sale (Jupiter, JUP → USDC) | `ADD SOLSCAN LINK` |
| Payout (agent → owner) | `ADD SOLSCAN LINK` |

## Demo video

<!-- REPLACE with the YouTube, Loom or X link (3 minutes max) before submitting -->
`ADD DEMO VIDEO LINK`

## Quick start: run it in 5 minutes

**You need:** Node.js 20 or newer and a CoinGecko API key (a Demo key works for most features; top holders and the token picker's batch call work best with the Analyst key).

```bash
git clone https://github.com/MELcodes99/kage.git
cd kage
npm install
cp .env.example .env
```

Open `.env` and set at least:

COINGECKO_API_KEY=your_key

with a Demo key, also set:
COINGECKO_BASE=https://api.coingecko.com/api/v3

OWNER_PUBKEY=your_solana_wallet_address


Create the agent wallet, then start Kage:

```bash
npm run keygen
npm start
```

Open **http://localhost:3000**, click **＋ New Mission**, paste a token mint (for example QEPE: `A5uLjxNRJEJeR7gUGYGJJePXkFC6Wijq7neJnh3s5AaL`), enter an amount and click **Deploy Kage · simulation**. Kage starts its first round right away.

**Optional, live mode:** set `LIVE_ENABLED=true` and a small `MAX_LIVE_USD`, send about 0.02 SOL to the agent address that `npm run keygen` printed, and choose **Live · real swaps** in the mission window. A dedicated RPC (for example Helius) in `SOLANA_RPC_URL` is recommended for live use.

### Scripts

| Command | What it does |
|---|---|
| `npm start` | Runs the agent loop and the dashboard / API server together |
| `npm run scout` | Lists trending Solana tokens where dumping a bag would be expensive (CoinGecko + Jupiter) |
| `npm run benchmark [amount]` | Shows what dumping the `.env` token at once would cost right now |
| `npm run keygen` | Creates the agent wallet (refuses to overwrite an existing one) |
| `npm run reset` | Starts a fresh mission from `.env` and runs one round |
| `npm run once` | Runs a single round of the current mission |

### Configuration

| Variable | Purpose | Default |
|---|---|---|
| `COINGECKO_API_KEY` / `COINGECKO_BASE` | CoinGecko key and base URL (Pro or Demo) | Pro URL |
| `SOLANA_RPC_URL` | Solana mainnet RPC | public RPC |
| `AGENT_KEYPAIR_PATH` / `AGENT_SECRET_KEY` | Agent wallet as a file, or as an env var on hosts | `./agent.keypair.json` |
| `OWNER_PUBKEY` | Default mission owner | none |
| `MODE` | Default mode for `.env` missions: `sim` or `live` | `sim` |
| `LIVE_ENABLED` / `MAX_LIVE_USD` | Allow live missions from the dashboard, and their cap | `false` / `50` |
| `MAX_IMPACT_BPS`, `MAX_QUOTE_GAP_BPS`, `STOP_DROP_PCT`, `MIN_SELL_USD` | Guard limits for `.env` missions | 150, 300, 20, 5 |
| `TOKEN_MINT`, `SELL_AMOUNT`, `DEADLINE`, `POLL_SECONDS` | Default mission when none is deployed from the dashboard | see `.env.example` |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Optional Telegram updates | none |
| `PORT` / `PUBLIC_URL` | Server port and public URL (for the Blink) | 3000 / localhost |

### API

| Route | Purpose |
|---|---|
| `GET /api/dashboard` | Mission state, ledger, dump baseline and Kage score |
| `GET /api/wallet/tokens?owner=` | Tokens in a wallet, labelled and priced with CoinGecko |
| `GET /api/mission/preview?mint=&amount=&owner=` | Price, liquidity, max safe sale and dump cost before deploying |
| `POST /api/mission/deploy-sim` | Start a simulation mission |
| `POST /api/mission/deposit` → `POST /api/mission/confirm` | Live mission: build the deposit, then verify it onchain and start |
| `GET` / `POST /api/actions/control`, `POST /api/actions/confirm` | Solana Actions: pause, resume or abort, signed by the owner |

## Project structure

src/
  agent.ts the autonomous loop: data, stop rule, radar, plan, guard, execute, ledger, payout
  coingecko.ts CoinGecko onchain client; every call returns its source and timestamp
  planner.ts liquidity-weighted price, max safe sale per pool, sale sizing
  guard.ts Jupiter quote vs CoinGecko price; gap and impact limits
  radar.ts top-holder and sell-pressure urgency
  executor.ts sim and live swaps through Jupiter; agent wallet
  wallet.ts deposit, onchain deposit verification, payout (SPL instructions)
  mission.ts mission config and lifecycle
  missionRoutes.ts preview, wallet tokens, deploy, deposit and confirm
  server.ts dashboard, Solana Actions and owner control
  compare.ts dump baseline and Kage execution cost
  ledger.ts decision log with sources
  scout.ts finds tokens where dumping is expensive
public/ dashboard (light, dark, mobile) and mission flow


## Why Kage outlives the hackathon

Price impact on the long tail won't go away: new tokens launch with thin pools every day, and every one of them eventually has holders, teams and treasuries that need to sell. Kage is built as a product, not a demo:

- **A clear business model:** a small fee taken only from the money Kage saves compared with dumping, which the Dump vs Kage panel already measures.
- **Team mode for DAOs and token teams:** sales proposed or executed within a Squads multisig spending limit, so treasuries never hand over custody.
- **A per-user vault program:** replace the shared agent wallet with an onchain vault per mission, so funds are separated by design.
- **Kage as a tool for other agents:** expose "exit this position safely" as an MCP tool and Solana Agent Kit plugin, so any trading agent can call Kage instead of swapping blindly.
- **Smarter sizing:** use OHLCV and trade history from CoinGecko to learn when each pool is deepest during the day.

## Built during the hackathon

Kage was designed and built from scratch between **10 and 15 December 2026** for the CoinGecko API × Superteam Solana Hackathon. Commit history: [github.com/MELcodes99/kage/commits/main](https://github.com/MELcodes99/kage/commits/main).

## Hackathon requirements checklist

| Requirement from the brief | Where |
|---|---|
| CoinGecko API data is a core part of the product | [How CoinGecko API is used](#how-coingecko-api-is-used): every decision depends on it |
| Uses Solana (onchain data, wallet, transactions, Actions) | [How Solana is used](#how-solana-is-used) |
| Live app or demo | https://kage-no6r.onrender.com |
| Public GitHub repo | this repo |
| Demo video, 3 minutes max | [Demo video](#demo-video) |
| README with setup steps and `.env.example` (no real keys) | [Quick start](#quick-start-run-it-in-5-minutes), [`.env.example`](.env.example) |
| "How CoinGecko API is used" section | [here](#how-coingecko-api-is-used) |
| "How Solana is used" section | [here](#how-solana-is-used) |
| CoinGecko data attributed wherever it's shown | dashboard footer, Telegram updates, Blink description |
| No committed API keys, no fabricated results | `.gitignore`, results backed by quotes and onchain transactions |

## Known limitations

- Simulated sales don't move the pool, so sim results on thin tokens are optimistic (see [Results](#results)).
- One mission runs at a time per server, and all live missions share one agent wallet. A per-user vault program is on the roadmap.
- The impact estimate assumes constant-product pools. Concentrated-liquidity pools can differ, which is why every sale is checked against a real Jupiter quote and self-corrected before it's sent.
- Some tokens have no top-holder data on CoinGecko. Kage then skips that signal and says so in the log.
- Dialect's dial.to Blink viewer was offline during the hackathon. The Actions endpoints follow the spec and are used by the dashboard's control buttons.

## Credits

- Market data provided by [CoinGecko](https://www.coingecko.com/en/api)
- Swaps by [Jupiter](https://jup.ag)
- Kanji 影 drawn from [Noto Serif JP](https://fonts.google.com/noto/specimen/Noto+Serif+JP) (SIL Open Font License)
- Built by [@mel_sol1](https://x.com/mel_sol1)
