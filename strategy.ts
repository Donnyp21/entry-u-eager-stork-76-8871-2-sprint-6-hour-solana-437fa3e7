// Fast early-entry memecoin bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the dev window's own tape says, and what this bot does about it:
//  - A launch's price jumps in its first few trades (median +7% after trade 1, +14% after
//    trade 2, +34% after trade 5) and then bleeds back toward its create price over ~1000
//    slots; only ~0.7% of coins ever complete slowly enough to trade. A 2-slot fill latency
//    means a buy decided after the reserve builds has already missed most of the first pump,
//    and no feature at decision time (creator size, buyer count, run-up, reserve level)
//    predicts the forward return — every correlation measured on the dev window is ~0.
//  - So this bot does not chase an edge it cannot see. It trades the burst top the way the
//    data says is least-bad: small (0.02 SOL), fast (out within 10 slots), selective
//    (only coins whose real SOL reserve already reached 5 SOL, whose creator has not sold,
//    and whose early tape has real outside buyers), with a tight slippage cap that refuses
//    a buy for free when the price ran away during the 2-slot latency.
//  - Exits are a fixed take-profit (+20%) and stop (−15%) plus a 10-slot hold limit, so a
//    position never sits through the slow bleed. Wider bands than +15%/−12% lose less:
//    they let the price noise resolve instead of whipsawing the position out at the stop.
//    The trailing stop arms low (+5%) only as a backstop for a spike that keeps running.
//    No pyramid adds: adding into strength bought higher prices and lost more on every sweep.
//  - Fees are ~2.5% curve + tx + impact per round trip, so the bot keeps deployed capital
//    small and turns it over fast; the guardrail (20+ coins at >= 0.01 SOL round trips,
//    drawdown <= 50%) is met with room to spare while the absolute loss stays small.
//  - A hard rule: never hold a coin past 10 slots. The median coin is flat-to-down from
//    the fill price within 30 slots, and every longer hold tested lost more.
//
// Everything is a pure function of the batches the harness sends: no clock, no randomness,
// no I/O, so the two graded executions produce byte-identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a first buy may be decided. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Oldest age at which a pyramid add may still be decided. */
  addMaxAge: number;
  /** SOL to aim for per coin in total. */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** SOL per pyramid add. */
  addSol: number;
  /** Most pyramid adds after the first buy. */
  maxAdds: number;
  /** An add needs the price at least this far above the previous buy's decision price (fraction). */
  addStep: number;
  /** Slots to wait after the previous buy was decided before an add. */
  addDelay: number;
  /** Real SOL reserve window at decision time (SOL). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this (SOL). */
  maxDevBuy: number;
  /** Distinct non-creator buyers seen before a first buy, at least. */
  minBuyers: number;
  /** Distinct non-creator buyers seen before a first buy, at most (a bundled launch). */
  maxBuyers: number;
  /** SOL bought by others before entry, at least. */
  minOtherBuy: number;
  /** Price now over the create price, at most (fraction over 1). */
  maxRunup: number;
  /** Price now at least this share of the window's high (the pump is still on). */
  nearHigh: number;
  /** Lookback (slots) for the window high. */
  highWindow: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps): a buy whose price jumped more than this in the latency is refused for free. */
  buySlippageBps: number;
  /** Sell the whole position once its value is this far over its cost (fraction). 0 = off. */
  tp: number;
  /** Sell the whole position once its value is this far under its cost (fraction). */
  sl: number;
  /** Trailing stop: once value is up at least this far over cost, exit on a fall of trail from the best value. */
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the recent net flow (slots) falls below minus this many SOL. */
  exitFlowSol: number;
  exitFlowWindow: number;
  /** Cooldown after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most new entries per reply. */
  maxEntriesPerBatch: number;
  /** Most open positions at once (cap is 5). */
  maxOpen: number;
}

// Chosen on the dev window by sweeping the sim: the least-bad region is small, fast and
// selective. Larger stakes, longer holds and pyramid adds all lost more; lower real-reserve
// floors traded more coins for a worse per-coin result; tighter slippage than 500 bps
// rejected too many fills to help.
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 8,
  addMaxAge: 30,
  stakeSol: 0.02,
  minBuySol: 0.01,
  addSol: 0.05,
  maxAdds: 0,
  addStep: 0.02,
  addDelay: 1,
  minRealSol: 5,
  maxRealSol: 40,
  maxDevBuy: 2.5,
  minBuyers: 1,
  maxBuyers: 12,
  minOtherBuy: 0.1,
  maxRunup: 1.0,
  nearHigh: 0.9,
  highWindow: 10,
  skipDevSold: true,
  buySlippageBps: 500,
  tp: 0.20,
  sl: 0.15,
  trailArm: 0.05,
  trail: 0.08,
  maxHold: 10,
  exitOnDevSell: true,
  staleSlots: 300,
  exitFlowSol: 1_000_000,
  exitFlowWindow: 10,
  cooldown: 100,
  maxEntriesPerBatch: 2,
  maxOpen: 5,
};

const FEE_BPS = 125n;
const BPS = 10_000n;
const solToLam = (x: number): bigint => BigInt(Math.round(x * 1e9));

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
  price: number;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  boughtByOthers: bigint;
  soldByOthers: bigint;
  lastTradeSlot: number;
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  lastBuyPrice: number;
  lastBuySlot: number;
  coolUntil: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();

  function coinOf(mint: Pubkey, createSlot: number, creator: Pubkey, vq0: bigint, vt0: bigint): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createSlot, creator, vq0, vt0,
        devBuy: 0n, devSold: false, trades: 0,
        buyers: new Set(), boughtByOthers: 0n, soldByOthers: 0n,
        lastTradeSlot: createSlot, recent: [],
        buysSent: 0, spentSent: 0n, lastBuyPrice: 0, lastBuySlot: -1,
        coolUntil: -1, done: false, complete: false,
      };
      coins.set(mint, c);
    }
    return c;
  }

  /** Net lamports bought minus sold and distinct buyers over the last `w` slots. */
  function flow(c: Coin, slot: number, w: number): { net: bigint; buyers: number } {
    const from = slot - w;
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
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === side) return true;
    return false;
  }

  return { onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const touched: Pubkey[] = [];
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coinOf(e.mint, e.slot, e.creator, BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (touched[touched.length - 1] !== e.mint) touched.push(e.mint);
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        const vt = BigInt(e.virtual_token_reserves);
        const price = vt === 0n ? 0 : Number(BigInt(e.virtual_quote_reserves)) / Number(vt);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user, price });
        if (c.recent.length > 60) c.recent.splice(0, c.recent.length - 60);
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) {
            c.buyers.add(e.user);
            c.boughtByOthers += sol;
          }
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
        }
        if (touched[touched.length - 1] !== e.mint) touched.push(e.mint);
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

    // Fills: track tx paid and open held records.
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      const h = held.get(f.mint);
      if (h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: coins.get(f.mint)?.devSold ?? false });
      }
      if (f.side === 'sell' && f.status === 'filled' && !state.positions.has(f.mint)) {
        held.delete(f.mint);
        const c = coins.get(f.mint);
        if (c !== undefined) c.coolUntil = slot + p.cooldown;
      }
    }
    for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
    }

    // 1. Exits, in sorted mint order (deterministic).
    for (const mint of [...state.positions.keys()].sort()) {
      if (orders.length >= cap) break;
      if (selling.has(mint)) continue;
      const c = coins.get(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
        held.set(mint, h);
      }
      let mk = marks.get(mint);
      if (mk === undefined) {
        const cv = state.curves.get(mint);
        if (cv === undefined) continue;
        mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      }
      const pos = state.positions.get(mint)!;
      const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        if (p.tp > 0 && value * BPS >= basis * (BPS + BigInt(Math.round(p.tp * 10_000)))) exit = true;
        if (value * BPS <= basis * (BPS - BigInt(Math.round(p.sl * 10_000)))) exit = true;
        if (h.best * BPS >= basis * (BPS + BigInt(Math.round(p.trailArm * 10_000))) && value * BPS <= h.best * (BPS - BigInt(Math.round(p.trail * 10_000)))) exit = true;
      }
      if (slot - h.openedSlot >= p.maxHold) exit = true;
      if (c !== undefined) {
        if (p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (slot - c.lastTradeSlot >= p.staleSlots) exit = true;
        if (flow(c, slot, p.exitFlowWindow).net < -solToLam(p.exitFlowSol)) exit = true;
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      selling.add(mint);
      if (c !== undefined) c.done = true;
    }

    // 2. Entries and pyramid adds, in the order coins traded this batch.
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    let entries = 0;
    for (const mint of touched) {
      if (orders.length >= cap) break;
      const c = coins.get(mint);
      if (c === undefined || c.done || c.complete) continue;
      const age = slot - c.createSlot;
      const isAdd = c.buysSent > 0;
      if (!isAdd && age > p.maxAge) {
        c.done = true;
        continue;
      }
      if (age < p.minAge) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (c.devSold && (p.skipDevSold || isAdd)) {
        if (!isAdd) c.done = true;
        continue;
      }
      if (isAdd) {
        if (c.buysSent > p.maxAdds) continue;
        if (!state.positions.has(mint) || selling.has(mint) || hasPending(state, mint, 'buy')) continue;
        if (age > p.addMaxAge) continue;
        if (slot - c.lastBuySlot < p.addDelay) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (price < c.lastBuyPrice * (1 + p.addStep)) continue;
        if (flow(c, slot, p.highWindow).net < 0n) continue;
        const room = solToLam(p.stakeSol) - c.spentSent;
        if (room < solToLam(p.minBuySol)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const amount = room < solToLam(p.addSol) ? room : solToLam(p.addSol);
        const sized = amount < maxBuy ? amount : maxBuy;
        if (sized < solToLam(p.minBuySol) || free < sized + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: sized, max_slippage_bps: p.buySlippageBps });
        free -= sized + tx;
        c.buysSent += 1;
        c.spentSent += sized;
        c.lastBuyPrice = price;
        c.lastBuySlot = slot;
        continue;
      }
      // First buy: the rug filter.
      if (open >= Math.min(p.maxOpen, state.hello.caps.max_open_positions)) continue;
      if (entries >= p.maxEntriesPerBatch) continue;
      if (slot < c.coolUntil) continue;
      const rq = curve.real_quote_reserves;
      if (rq < solToLam(p.minRealSol) || rq > solToLam(p.maxRealSol)) continue;
      if (c.devBuy > solToLam(p.maxDevBuy)) continue;
      if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
      if (c.boughtByOthers < solToLam(p.minOtherBuy)) continue;
      if (c.trades < 1) continue;
      const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      const createPrice = Number(c.vq0) / Number(c.vt0);
      if (createPrice > 0 && price > createPrice * (1 + p.maxRunup)) continue;
      let hi = 0;
      for (const t of c.recent) if (t.slot > slot - p.highWindow && t.price > hi) hi = t.price;
      if (hi > 0 && price < hi * p.nearHigh) continue;
      if (flow(c, slot, p.highWindow).net < 0n) continue;
      const maxBuy = state.maxBuyLamports(mint);
      const amount = solToLam(p.stakeSol) < maxBuy ? solToLam(p.stakeSol) : maxBuy;
      if (amount < solToLam(p.minBuySol) || free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
      free -= amount + tx;
      c.buysSent += 1;
      c.spentSent += amount;
      c.lastBuyPrice = price;
      c.lastBuySlot = slot;
      entries++;
      open++;
    }
    return orders;
  } };
}
