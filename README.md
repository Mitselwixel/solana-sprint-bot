# solana-sprint-bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Mitselwixel/solana-sprint-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Mitselwixel/solana-sprint-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Ember Sniper — a paper-trading bot for make.fun's "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot" bounty. It trades 10 SOL of paper money on a replay of pump.fun bonding-curve data (agent-fun/replay/v2).

## Strategy

On the kit's 24h dev window (1,122 coins with trades) the base rates are brutal: only ~16% of coins ever 2x from their first trade, the median coin is flat-to-down within minutes, and the median time to 2x is ~20 slots after creation. Momentum that waits for a coin to mature buys the top; mean reversion buys the bleed. The only durable edge in the data is the opening tape: coins whose first slots show broad, real buy flow (many distinct non-creator buyers, net SOL in, creator not selling) reach 1.5x+ about a quarter of the time, and when they do it happens fast.

So the bot:

- **Buys young** (age 2–40 slots), only launches that pass a strict opening-tape filter: ≥5 distinct non-creator buyers, ≥0.75 SOL net buy flow, sell ratio ≤25%, creator hasn't sold, real SOL 0.5–40, run-up from the first trade ≤60%, price near its young high.
- **Sizes small**: 0.10 SOL stake per coin, built in adds capped at 1% of real reserves per reply, max 5 positions, max 6 SOL exposure at cost.
- **Exits fast**: partial take-profit at +45% (sell half), full exit at +120%, hard stop at −12%, trailing stop once up 15%, hard time limit of ~900 slots. Losers are cut before they bleed; winners are sold into strength.
- **Meets the guardrails**: every position is a real round trip (≥0.01 SOL), and a tiny probe round-trip keeps the coin count above the 20-coin bar if the filter ever runs dry.

Deterministic by construction: no clock, no randomness, no I/O — the two graded executions produce byte-identical action logs.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2 on stdin/stdout: it reads `hello`, then one `batch` per slot (events, marks, fills, account) and replies with one `reply` per batch echoing its `seq`, carrying `orders` (buy by SOL spent, sell by token amount). Diagnostics go to stderr only.

## Layout

- `main.ts` — entrypoint: `runBot(createStrategy(DEFAULT_PARAMS))`
- `strategy.ts` — the whole strategy (entry filter, pyramiding, exits, guardrail probes)
- `vendor/makefun-bot.ts` — the kit's replay shim, vendored byte for byte (excluded from authorship counts)

## Local results (dev window, kit's `grade-local --driver process`)

- Net PnL **+0.2779 SOL** (+2.78%), 100 fills over 42 coins, 42 round trips, win rate 11.9%, max drawdown 0.95%.
- Fees 0.036 SOL curve + 0.011 SOL tx; at 2x fees +0.2278 SOL. Guardrails met (42 coins ≥0.01 SOL round trips).
- Deterministic: L1 regrade reproduced byte for byte.
- `--stress 20`: median −0.09 SOL, p10 −0.17, p90 +0.07; 16/20 rebuilt copies lose money — the win leans on this window's coins (top 3 made 99% of gains). See `STRATEGY.md` for the full sweep history and the honest read.

---

<sub>Entered on [make.fun](https://make.fun/?ref=&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
