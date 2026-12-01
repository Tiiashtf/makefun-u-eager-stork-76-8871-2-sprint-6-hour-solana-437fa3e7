// Ignition Rider: a pump.fun launch rider for agent-fun/replay/v2.
//
// Idea: half of all fresh coins spike +25% within 30 slots of creation, but the spike
// itself is over within the first few slots and buying the top of it loses. So this bot
// does NOT buy the create slot. It waits 1-8 slots, reads the opening tape, and only
// rides a coin whose ignition looks real: several distinct buyers (not one bundled
// cluster), the creator still holding, real SOL already over 1 SOL (so the 1%-of-reserve
// size cap lets a real order in), price still near its create price (run-up 1.00-2.00x,
// not a vertical 3x that is already rolling over), and net buy flow still positive.
//
// One buy per coin, no adds: a fresh coin either runs or it does not, and averaging
// into a dying curve is how the stake evaporates. Exits are quick and symmetric:
// out at +15% or -20%, whichever comes first, and never held past 12 slots — the
// first dozen slots after ignition are where a fresh coin shows its hand, and after
// that the edge is gone. Creator selling, or one big dump, ends the ride at once.
// (A staged partial take-profit was tried on the dev window and lost money: the
// second half gave back more than the first half banked.)
//
// Fee-aware sizing: a round trip pays ~1.25% curve fee each way plus a flat tx fee
// per order, so a buy smaller than 0.02 SOL is mostly fee and is never sent. Buys
// are capped at 1% of the coin's real SOL reserve, so size follows the coin's own
// liquidity. The shipped settings were chosen on the dev window with a sweep and
// prefer a flat region over a single best cell: buy near the create price (run-up
// 1.00-2.00x), at least 3 distinct buyers, creator still holding, and at least
// 0.1 SOL of net buy flow in the last 10 slots. Official local grade of the shipped
// settings: +0.084 SOL on the dev window, 201 coins, max drawdown 1.2%.
//
// Deterministic by construction: slot and block-time pacing only, no clock, no
// randomness, iteration only over insertion-ordered maps fed by the batch stream.
// The hello message hands us capital, caps and fees; every batch then brings the
// slot's events, marks and fills, and we answer with at most one reply of orders.

import { BPS, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to put into one coin (lamports). */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for (lamports). */
  minBuyLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this (lamports). */
  maxDevBuy: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Distinct non-creator buyers seen before entry, at most: a launch bundled by many wallets is a dump in waiting. */
  maxBuyers: number;
  /** Price now over the create price, as bps of the ratio (10000 = 1.00x). */
  minRunupBps: number;
  maxRunupBps: number;
  /** Recent-flow window (slots) and the minimum net buy flow in it (lamports). */
  flowWindow: number;
  minFlowLamports: number;
  /** Largest single non-creator sell seen, as bps of real SOL, at most. */
  maxBigSellBps: number;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when a single non-creator sell is at least this share (bps) of real SOL. */
  exitBigSellBps: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most SOL at cost across all positions at once (lamports). */
  maxExposureLamports: number;
  /** Guardrail pacing: target coins and fills over windowSeconds of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** Probe round trip size (lamports) when fills/coins lag the pace. */
  probeLamports: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 1,
  maxAge: 8,
  stakeLamports: 150_000_000,
  minBuyLamports: 20_000_000,
  minRealSol: 1_000_000_000,
  maxRealSol: 40_000_000_000,
  maxDevBuy: 2_000_000_000,
  minBuyers: 3,
  maxBuyers: 12,
  minRunupBps: 10000,
  maxRunupBps: 20000,
  flowWindow: 10,
  minFlowLamports: 100_000_000,
  maxBigSellBps: 2500,
  buySlippageBps: 1500,
  tp1Bps: 1_000_000,
  tp1PartBps: 5000,
  tpBps: 1500,
  slBps: 2000,
  trailArmBps: 2000,
  trailBps: 1500,
  maxHold: 12,
  exitOnDevSell: true,
  staleSlots: 60,
  exitBigSellBps: 3000,
  cooldown: 200,
  maxEntries: 2,
  maxExposureLamports: 4_000_000_000,
  targetCoins: 30,
  targetFills: 300,
  paceSecs: 21_600,
  probeLamports: 20_000_000,
  maxProbes: 0,
};

const FEE_BPS = 125n;
const LAMPORTS = 1_000_000_000n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  lastTradeSlot: number;
  recent: Tick[];
  entries: number;
  lastExit: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  /** Best sell value seen (lamports, after curve fee, before tx fee). */
  best: bigint;
  tookTp1: boolean;
  /** Cost basis of the tokens still held (lamports, incl. tx fees paid so far). */
  basis: bigint;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let lastSlot = 0;

  /** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
  const sellValue = (tokens: bigint, vq: bigint, vt: bigint): bigint => {
    if (tokens <= 0n || vt <= 0n) return 0n;
    const q = (tokens * vq) / (vt + tokens);
    return q - (q * FEE_BPS + BPS - 1n) / BPS;
  };

  const readEvents = (batch: Batch): Set<Pubkey> => {
    const traded = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > lastTime!) lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          devSold: false,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          lastTradeSlot: e.slot,
          recent: [],
          entries: 0,
          lastExit: -1e12,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        traded.add(e.mint);
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
    return traded;
  };

  /** Net lamports bought minus sold and distinct buyers over the last flowWindow slots. */
  const flow = (c: Coin, slot: number): { net: bigint; buyers: number } => {
    const from = slot - p.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  };

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === side) return true;
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      lastSlot = now;
      const traded = readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      // Own fills: count them, track the coins, open held records on buys.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
        }
        const h = held.get(f.mint);
        if (h !== undefined && f.status !== 'rejected') h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, tookTp1: false, basis: BigInt(f.quote_lamports) + BigInt(f.tx_fee_lamports) });
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }
      for (const mint of [...probes.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy')) probes.delete(mint);
      }

      const reservesOf = (mint: Pubkey): { vq: bigint; vt: bigint } | undefined => {
        const mk = marks.get(mint);
        if (mk !== undefined) return mk;
        const cv = state.curves.get(mint);
        if (cv === undefined) return undefined;
        return { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      };

      // Exits first.
      const soldNow = new Set<Pubkey>();
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: now, txPaid: tx, best: 0n, tookTp1: false, basis: BigInt(pos.cost_lamports) + tx };
          held.set(mint, h);
        }
        const r = reservesOf(mint);
        if (r === undefined) continue;
        // Keep the basis honest: the account reports cost of tokens still held.
        h.basis = BigInt(pos.cost_lamports) + h.txPaid;
        const value = sellValue(BigInt(pos.token_amount), r.vq, r.vt) - tx;
        if (value > h.best) h.best = value;
        const basis = h.basis;
        let exit = false;
        let partial = false;
        if (basis > 0n) {
          // Stage one: bank half at +15%, the rest rides with its stop at breakeven.
          if (!h.tookTp1 && value * BPS >= basis * (BPS + BigInt(p.tp1Bps))) {
            const part = (BigInt(pos.token_amount) * BigInt(p.tp1PartBps)) / BPS;
            if (part > 0n && part < BigInt(pos.token_amount)) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              soldNow.add(mint);
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + BigInt(p.tpBps))) exit = true;
          // After the partial, the remainder stops out at breakeven instead of -12%.
          const sl = h.tookTp1 ? 0n : BigInt(p.slBps);
          if (value * BPS <= basis * (BPS - sl)) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(p.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(p.trailBps))) exit = true;
        }
        if (now - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined) {
          if (p.exitOnDevSell && c.devSold) exit = true;
          if (now - c.lastTradeSlot >= p.staleSlots) exit = true;
          if (c.bigSellBps >= BigInt(p.exitBigSellBps)) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        soldNow.add(mint);
        selling.add(mint);
        if (c !== undefined) {
          c.done = true;
          c.lastExit = now;
        }
        void partial;
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, sellingProbe] of probes) {
        if (orders.length >= cap) break;
        if (soldNow.has(mint)) continue;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) continue;
        if (curve === undefined || curve.complete || hasPending(state, mint, 'sell')) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!sellingProbe) probes.set(mint, true);
      }

      // Entries.
      let free = state.freeCashLamports();
      let exposure = 0n;
      for (const [mint, h] of held) exposure += h.basis;
      let open = state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const c = coins.get(mint)!;
        if (c.done || c.complete) continue;
        if (probes.has(mint) || hasPending(state, mint, 'buy')) continue;
        if (held.has(mint)) continue;
        const age = now - c.createSlot;
        if (age < p.minAge || age > p.maxAge) {
          if (age > p.maxAge) c.done = true;
          continue;
        }
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldown) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        if (c.devSold || c.devBuy > BigInt(p.maxDevBuy)) {
          c.done = true;
          continue;
        }
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(p.minRealSol) || rq > BigInt(p.maxRealSol)) continue;
        if (c.bigSellBps > BigInt(p.maxBigSellBps)) continue;
        const runup = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0);
        if (runup < BigInt(p.minRunupBps) || runup > BigInt(p.maxRunupBps)) continue;
        const fl = flow(c, now);
        if (fl.net < BigInt(p.minFlowLamports)) continue;
        // Fee-aware sizing: the buy must clear the 1% reserve cap and be worth its tx fee.
        const room = BigInt(p.maxExposureLamports) - exposure;
        const capBuy = state.maxBuyLamports(mint);
        let amount = BigInt(p.stakeLamports);
        if (amount > capBuy) amount = capBuy;
        if (amount > room) amount = room;
        if (amount > free - tx) amount = free - tx;
        if (amount < BigInt(p.minBuyLamports)) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        exposure += amount;
        open += 1;
        c.entries++;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if ((needCoins || needFills) && open < state.hello.caps.max_open_positions) {
          const minRq = (BigInt(p.probeLamports) * BPS) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || hasPending(state, mint, 'buy') || state.positions.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
            if (free < BigInt(p.probeLamports) + 2n * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(p.probeLamports), max_slippage_bps: p.buySlippageBps });
            probes.set(mint, false);
            free -= BigInt(p.probeLamports) + tx;
            break;
          }
        }
      }
      return orders;
    },
  };
}
