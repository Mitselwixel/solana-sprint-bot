# Ember Sniper — strategy notes

## Market facts (kit dev window, 24h, 1,122 coins with trades)

- Only 16% of coins ever 2x from their first trade; 8.8% 3x; 5.3% 5x; 3% 10x.
- Median time to 2x is ~20 slots after creation; 165 of 184 2x's happen within 500 slots.
- Median coin's worst dip (max adverse excursion) is −25%; median forward return at +150 slots is −8% to −14%.
- Round-trip cost is ~2.5% curve fees + 2 × 0.000105 SOL tx fees, so a 0.01 SOL trade pays ~5% in fees — small trades must win big or not trade at all.

## What did not work (offline sim on the dev window, kit `sim.ts` port)

| Approach | Net PnL (SOL) |
|---|---|
| House pilot momentum (minAge 500) | −9.49 (grade-local) |
| House pilot reversion | −4.07 (grade-local) |
| House pilot sniper | −0.46 (grade-local) |
| Tight stop (−2% / −5%), fast TP | −0.14 — exits are almost all fees; the stop fires on noise |
| Wide stop + flat 0.10 SOL stake, TP 1.3–2.0 | −0.68 (Python model) |
| Big pyramid adds (0.05/0.10/0.20 SOL) | −0.19 — adds fill at the top, then the dump |
| Chase adds with no protection exits | −0.61 — losers ride to the stop |
| Removing the protection exits entirely | −0.61 vs −0.20 with them |

Two lessons: (1) a tight stop is death by noise and a wide stop needs protection exits
(creator sell / big sell / fading tape) to cut the bleed; (2) big adds concentrate capital
at the top of the spike — small adds (0.03–0.05 SOL) into confirmed strength work better.

## What works (final parameters)

- **Entry, age 2–20 slots:** ≥9 distinct non-creator buyers, ≥1.5 SOL net buy flow,
  sell ratio ≤25%, creator not selling, real SOL 1–40, run-up ≤30% from the first trade,
  price ≥90% of its young high. One-factor sweeps: 5 buyers −0.28, 9 buyers −0.08,
  11 buyers −0.03; run-up 1.6 −0.23, 1.3 −0.07; age 80 −0.13, age 20 −0.09.
- **Size:** first buy 0.03 SOL, chase-adds ≤0.05 SOL while price steps +5% from the
  last buy and value/cost ≥1.15, up to 0.20 SOL per coin. (0.03/0.05/0.20 beats
  0.02/0.03/0.11: +0.27 vs +0.09.)
- **Exits:** partial TP at value/cost 1.3 (sell half), full exit at 2.5, −50% stop,
  price trail 0.70 of peak once price doubled (trail 0.70: +0.09, 0.75: +0.01,
  0.80: −0.02), max hold 1200 slots. Protection exits: creator sell, single sell
  ≥2 SOL, net flow < −1 SOL over 60 slots, stale 400 slots.
- **Guardrails:** probes of 0.01 SOL keep the coin count at the 20-coin bar; the
  strict filter alone finds ~9 coins per 6h, so probes carry the bar on the final window.

## Final dev numbers (offline sim, kit `sim.ts`)

- Net PnL **+0.2794 SOL** (+0.2271 at 2x fees), 100 fills, 42 coins, 42 trips,
  5 wins (11.9%), max drawdown 1.0%, 1 rejected (max_slippage), 0 failed.
- The win is concentrated: 5 winning trips pay for 37 losing ones. Expect high
  variance on the 6h final window — the prize needs one of the few runners, and
  this bot is built to be in them with size.

## Verification (kit `grade-local --driver process`, official)

- Net PnL **+0.2779 SOL** (return +2.78%, 90% interval −0.11…+0.95 SOL),
  100 fills over 42 coins, 42 round trips, win rate 11.9%, max drawdown 0.95%.
- Fees 0.036 SOL curve + 0.011 SOL tx; at 2x fees +0.2278 SOL.
- **Guardrails met:** 42 coins hold a round trip ≥0.01 SOL, drawdown 0.95% ≤ 50%.
- L1 regrade reproduced byte for byte (deterministic); action_log_sha256
  `a8dc358486ae7ba7d77648fb4de0bbac726c1204b8b8b2d54b06990178a3256a`.
- `--stress 20` (block surrogates of the dev window): median −0.09, p10 −0.17,
  p90 +0.07 SOL; 16 of 20 copies lost money; the dev score sits above 20/20
  copies. Honest read: the win is concentrated — the top 3 coins made 99% of
  the gains, and without them net PnL is −0.10 SOL. The score leans on this
  window's own coins; it is not a forecast of the final window. The bot is a
  concentrated runner-catcher by design: it only pays if the final window has
  runners it catches. For comparison the house pilots on the same dev window:
  momentum −9.49, reversion −4.07, sniper −0.46 SOL.
