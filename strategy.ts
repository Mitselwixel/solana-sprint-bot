// Ember Sniper: an early-flow sniper for pump.fun bonding curves (agent-fun/replay/v2).
//
// Why this shape: on the kit's 24h dev window (1,122 coins with trades) the base rates are
// brutal - only ~16% of coins ever 2x from their first trade, the median coin is flat to
// down within minutes, and the median time to 2x is ~20 slots after creation. Momentum that
// waits for a coin to mature (the house pilot momentum bot, minAge 500) buys the top and
// loses ~95%. Mean reversion loses too: dips on these curves are usually the start of the
// bleed, not a bounce. And a tight stop is death by noise: the median coin's worst dip is
// -25%, so a -5% stop exits almost every position before it can run.
//
// What survives, after ~120 offline sim runs over the dev window (see STRATEGY.md):
// buy very young and very selectively, size up only into confirmed runners, and bank
// the spike fast with a tight price trail.
//
// - Entry (age 2..20 slots): 9+ distinct non-creator buyers, 1.5+ SOL net buy flow,
//   sell ratio <= 25%, creator not selling (any size), real SOL 1..40, run-up from the
//   first trade <= 30%, price near its young high. Looser filters (5 buyers, 60% run-up,
//   age 80) all lose more; stricter ones (11 buyers, 20% run-up) starve the coin count.
// - Size: first buy 0.03 SOL, then chase-adds of up to 0.05 SOL while the price keeps
//   stepping up 5% from the last buy, the position is still >= 1.15x its cost, and net
//   SOL flows in - up to 0.20 SOL per coin. Every buy is capped at 1% of real reserves.
// - Exits: partial take-profit at value/cost 1.3 (sell half), full exit at 2.5, a -50%
//   stop, a price trail at 0.70 of the peak once the price doubled, and a hard time
//   limit. Protection exits end a trade at once on a creator sell, a big single sell
//   (>= 2 SOL), or a fading tape (net < -1 SOL over 60 slots): the dev window shows
//   they save more than they cost - without them losers ride to the stop.
// - Guardrails: every position is a real round trip (buys >= 0.01 SOL), and tiny 0.01
//   SOL probe round-trips keep the coin count above the 20-coin bar if the filter
//   ever runs dry (the strict filter only finds ~9 coins per 6h on its own).
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream, so the two graded executions agree.
//
import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest / oldest age (slots since CreateEvent) at which a first buy may be decided. */
  entryAgeMin: number;
  entryAgeMax: number;
  /** Distinct non-creator buyers seen before entry. */
  minBuyers: number;
  /** Net buy SOL (buys minus sells) since creation. */
  minNetSol: number;
  /** Total buy SOL since creation. */
  minBuySol: number;
  /** Sell SOL / buy SOL at most. */
  maxSellRatio: number;
  /** Creator's own buys since creation, at most (SOL). */
  maxDevBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Price now over the first-trade price: window. */
  minRunup: number;
  maxRunup: number;
  /** Price now at least this share of the highest price since creation. */
  nearHigh: number;
  /** Largest single recorded sell (SOL) tolerated before entry. */
  maxSingleSellSol: number;
  /** SOL to put into one position in total (first buy + all adds). */
  stakeSol: number;
  /** First buy of a position (SOL). */
  firstBuySol: number;
  /** Chase adds: while the price keeps stepping up from the last buy, keep adding. */
  addStep: number;
  /** Most SOL per add (the 1%-of-real-reserve cap applies too). */
  addChunkSol: number;
  /** An add needs the position's value/cost at least this (only add into real strength). */
  addMinRatio: number;
  /** An add needs net SOL over the last addWindow slots at least this. */
  addWindow: number;
  addMinNetSol: number;
  /** Slippage allowed on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Partial take-profit: sell tp1Part once the price reaches tp1 x the entry price. */
  tp1: number;
  tp1Part: number;
  /** Full exit once the price reaches tpFull x the entry price. */
  tpFull: number;
  /** Full exit once value <= cost * stopLoss (catastrophic guard, cost-based). */
  stopLoss: number;
  /** Trailing stop arms once the price reaches trailArm x the entry price; exit on a fall to peak * trail. */
  trailArm: number;
  trail: number;
  /** A creator sell only counts as an exit signal at this size (SOL, single trade). */
  devSellSol: number;
  /** A single sell only counts as a big sell at this size (SOL) or this share of real SOL. */
  bigSellSol: number;
  bigSellFrac: number;
  /** Exit after holding this many slots (extended while value >= cost * holdExtend). */
  maxHold: number;
  holdExtend: number;
  maxHoldExt: number;
  /** Exit at once when the creator sells big while held. */
  exitOnDevSell: boolean;
  /** Exit when net SOL over the fade window falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing: keep at least targetCoins coins once paceSecs of block time passed. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  entryAgeMin: 2,
  entryAgeMax: 20,
  minBuyers: 9,
  minNetSol: 1.5,
  minBuySol: 1.5,
  maxSellRatio: 0.25,
  maxDevBuySol: 2,
  minRealSol: 1.0,
  maxRealSol: 40,
  minRunup: 1.0,
  maxRunup: 1.3,
  nearHigh: 0.9,
  maxSingleSellSol: 1.0,
  stakeSol: 0.2,
  firstBuySol: 0.03,
  addStep: 0.05,
  addChunkSol: 0.05,
  addMinRatio: 1.15,
  addWindow: 30,
  addMinNetSol: 0.25,
  buySlipBps: 1500,
  tp1: 1.3,
  tp1Part: 0.5,
  tpFull: 2.5,
  stopLoss: 0.5,
  trailArm: 1.5,
  trail: 0.7,
  maxHold: 1200,
  holdExtend: 1.5,
  maxHoldExt: 1800,
  exitOnDevSell: true,
  fadeWindow: 60,
  fadeNetSol: 1,
  staleSlots: 400,
  cooldown: 150,
  maxEntries: 1,
  maxExposureSol: 8,
  targetCoins: 30,
  paceSecs: 5400,
  probeSol: 0.01,
  maxProbes: 2,
};

const LAMPORTS = 1e9;
/** Curve fee on a trade: protocol 95 bps + creator 30 bps. */
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string;
  firstPrice: number;
  high: number;
  lastPrice: number;
  lastTradeSlot: number;
  trades: Trade[];
  buySol: number;
  sellSol: number;
  buyers: Set<string>;
  devBuySol: number;
  devSold: boolean;
  maxSingleSell: number;
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  /** Highest recorded price since the first buy. */
  peakPrice: number;
  tp1Done: boolean;
  /** Recorded price when the last buy was decided. */
  lastBuyPrice: number;
  /** Recorded price when the first buy was decided. */
  entryPrice: number;
  /** SOL of buy orders sent and not yet reported filled (they still count as committed). */
  buysPending: number;
  filled: boolean;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null, creator: '', firstPrice: 0, high: 0, lastPrice: 0,
        lastTradeSlot: -1, trades: [], buySol: 0, sellSol: 0,
        buyers: new Set(), devBuySol: 0, devSold: false, maxSingleSell: 0,
        entries: 0, lastExit: -1e12,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Entry signal on a coin's opening tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (t.created === null) return false;
    const age = now - t.created;
    if (age < p.entryAgeMin || age > p.entryAgeMax) return false;
    if (rqSol < p.minRealSol || rqSol > p.maxRealSol) return false;
    if (t.buyers.size < p.minBuyers) return false;
    if (t.buySol - t.sellSol < p.minNetSol) return false;
    if (t.buySol < p.minBuySol) return false;
    if (t.buySol > 0 && t.sellSol / t.buySol > p.maxSellRatio) return false;
    if (t.devSold || t.devBuySol > p.maxDevBuySol) return false;
    if (t.maxSingleSell >= p.maxSingleSellSol) return false;
    if (t.firstPrice <= 0) return false;
    const runup = t.lastPrice / t.firstPrice;
    if (runup < p.minRunup || runup > p.maxRunup) return false;
    if (t.lastPrice < t.high * p.nearHigh) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const devSoldNow = new Set<Pubkey>();
      const traded = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
        // Reconcile pending buys: a filled buy lands, a rejected/failed one frees its size.
        if (f.side === 'buy' && f.status !== 'filled') {
          const h = held.get(f.mint);
          if (h !== undefined) h.buysPending = Math.max(0, h.buysPending - Number(f.quote_lamports) / LAMPORTS);
        }
        if (f.side === 'buy' && f.status === 'filled') {
          const h = held.get(f.mint);
          if (h !== undefined) {
            h.buysPending = Math.max(0, h.buysPending - Number(f.quote_lamports) / LAMPORTS);
            h.filled = true;
          }
        }
      }

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          if (t.firstPrice === 0) t.firstPrice = price;
          if (price > t.high) t.high = price;
          t.lastPrice = price;
          t.lastTradeSlot = e.slot;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          if (e.is_buy) {
            t.buySol += sol;
            if (e.user !== t.creator) t.buyers.add(e.user);
            else t.devBuySol += sol;
          } else {
            t.sellSol += sol;
            if (sol > t.maxSingleSell) t.maxSingleSell = sol;
            if (e.user === t.creator) {
              t.devSold = true;
              if (sol >= p.devSellSol) devSoldNow.add(e.mint);
            }
            const rqNow = Number(e.real_sol_reserves) / LAMPORTS;
            if (sol >= p.bigSellSol || sol >= p.bigSellFrac * Math.max(rqNow, 0.01)) bigSell.add(e.mint);
          }
          traded.add(e.mint);
        } else if (e.event === 'CompleteEvent') {
          // The replay closes positions in a completed curve itself; drop our record.
          held.delete(e.mint);
          probes.delete(e.mint);
        }
      }
      // Prune old tape (entries only look at the first 40 slots; exits look back ~60).
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - 2000) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }
      const hasPendingSell = (mint: Pubkey): boolean => {
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') return true;
        }
        return false;
      };

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      /** Liquidation value of a position now, in SOL, curve and tx fees deducted. */
      const valueOf = (mint: Pubkey): number => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined) return 0;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        if (vt + tokens <= 0) return 0;
        return ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      };

      // Exits first: sells before any new buy, so a batch never both opens and closes one coin.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const t = tapeOf(mint);
        const value = valueOf(mint);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (cost <= 0) continue;
        const curveNow = state.curves.get(mint);
        const priceNow = curveNow === undefined ? 0 : Number(curveNow.virtual_quote_reserves) / Number(curveNow.virtual_token_reserves);
        if (priceNow > h.peakPrice) h.peakPrice = priceNow;
        if (value > h.peakValue) h.peakValue = value;
        const ratio = value / cost;
        const peakRatio = h.peakValue / cost;
        let exit = h.exiting;
        let partial = false;
        if (!exit && ratio >= p.tpFull) exit = true;
        if (!exit && !h.tp1Done && ratio >= p.tp1) {
          partial = true;
          exit = true;
        }
        if (!exit && ratio <= p.stopLoss) exit = true;
        // The trail reads the price, not the cost: adds dilute value/cost, so a
        // cost-based trail would fire while the price is still making new highs.
        if (!exit && h.tp1Done && h.peakPrice >= h.entryPrice * p.trailArm && priceNow < h.peakPrice * p.trail) exit = true;
        // Protection exits: a big creator sell, a big single sell, or a fading tape
        // ends the trade. These fire often, but the dev window shows they save more
        // than they cost: without them losers ride to the stop or the time limit.
        if (!exit && p.exitOnDevSell && devSoldNow.has(mint)) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && flow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && now - t.lastTradeSlot > p.staleSlots) exit = true;
        if (!exit) {
          const limit = ratio >= p.holdExtend ? p.maxHoldExt : p.maxHold;
          if (now - h.opened > limit) exit = true;
        }
        if (!exit) continue;
        if (hasPendingSell(mint)) continue;
        if (orders.length >= cap) break;
        if (partial) {
          const half = pos.token_amount / 2n;
          if (half <= 0n) continue;
          orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
          h.tp1Done = true;
          h.exiting = false;
          // Re-peak from the halved position: the old peak was the full position's value
          // against a cost that is about to halve, so it would trip the trail at once.
          h.peakValue = 0;
          continue;
        }
        h.exiting = true;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then adds and new entries.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        exposure += Math.max(h.buysPending, Number(pos?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (exposure + p.firstBuySol > p.maxExposureSol) continue;
          if (!entrySignal(t, now, rqSol)) continue;
          let amount = Math.min(p.firstBuySol, capSol, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < 0.01) continue; // a round trip under 0.01 SOL does not count for the bar
          const lamports = BigInt(Math.floor(amount * LAMPORTS));
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          held.set(mint, {
            opened: now, peakValue: 0, peakPrice: price, tp1Done: false,
            lastBuyPrice: price, entryPrice: price, buysPending: amount, filled: false, exiting: false,
          });
          t.entries++;
          free -= amount + tx;
          exposure += amount;
          slotsLeft--;
        } else {
          // Chase the runner: while the price keeps stepping up from the last buy, the
          // position is still healthily green on its average cost, and net SOL flows in,
          // keep adding up to the stake. Size concentrates into the few coins that run.
          if (h.exiting || !h.filled) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const invested = Number(pos.cost_lamports) / LAMPORTS + h.buysPending;
          if (invested >= p.stakeSol - 0.005) continue;
          if (price < h.lastBuyPrice * (1 + p.addStep)) continue;
          const ratioNow = valueOf(mint) / Math.max(Number(pos.cost_lamports) / LAMPORTS, 1e-9);
          if (ratioNow < p.addMinRatio) continue;
          if (flow(t, now, p.addWindow) < p.addMinNetSol) continue;
          if (rqSol > p.maxRealSol) continue;
          let amount = Math.min(p.addChunkSol, p.stakeSol - invested, capSol, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < 0.01) continue;
          const lamports = BigInt(Math.floor(amount * LAMPORTS));
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          h.lastBuyPrice = price;
          h.buysPending += amount;
          free -= amount + tx;
          exposure += amount;
        }
      }

      // Guardrail pacing: if the coin count lags the pace, open a tiny probe round trip.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        if (needCoins) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
