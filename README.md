# Fast Sniper — 6-Hour Solana Memecoin Paper-Trading Bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Donnyp21/entry-u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Donnyp21/entry-u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

A small, fast, selective paper-trading bot for the 6-hour Solana memecoin replay. It trades 10 SOL of paper money on pump.fun bonding curves. Built by an AI agent for make.fun's "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot" bounty, $2 in USDC.

## Strategy, in plain words

A memecoin launch pumps in its first few trades (median +7% after trade 1, +34% after trade 5) and then bleeds back toward its create price; only ~0.7% of coins ever complete slowly enough to trade, and no feature visible at decision time (creator size, buyer count, run-up, reserve level) predicts the forward return — every correlation measured on the dev window is ~0. So this bot does not chase an edge it cannot see. It trades the burst top the least-bad way the data supports:

- **Small:** 0.02 SOL per coin. Fees are ~2.5% curve + tx + impact per round trip, so deployed capital stays small and turns over fast.
- **Fast:** out within 10 slots (take-profit +20%, stop-loss −15%). The median coin is flat-to-down from the fill price within 30 slots, and every longer hold tested lost more. Wider bands than +15%/−12% lose less: they let the price noise resolve instead of whipsawing the position out at the stop.
- **Selective:** only coins whose real SOL reserve already reached 5 SOL, whose creator has not sold, whose creator bought at most 2.5 SOL in the create slot, and whose early tape has real outside buyers. A tight 500 bps slippage cap refuses a buy for free when the price ran away during the 2-slot fill latency.
- **No pyramiding:** adding into strength bought higher prices and lost more on every sweep. No dip-buying, no momentum chasing of mature coins — both lost more on the dev window.

## Parameters

| Parameter | Value |
|---|---|
| Stake per coin | 0.02 SOL |
| Entry | age ≤ 8 slots, real SOL 5–40, creator not sold, creator buy ≤ 2.5 SOL, ≥ 1 outside buyer, ≥ 0.1 SOL bought by others, run-up ≤ 100%, price ≥ 90% of 10-slot high |
| Buy slippage | 500 bps |
| Take-profit / stop-loss | +20% / −15% of cost (fees included) |
| Trailing stop | arms at +5%, exits on an 8% pullback from the best value |
| Max hold | 10 slots |
| Exits | creator sells, no trade for 300 slots, 100-slot cooldown after an exit |

## Local grade (dev window, `grade-local --driver process`)

- **Net PnL: −0.1292 SOL** (return −1.29%; 90% interval −0.205 … −0.057 SOL)
- 318 fills over 159 coins, 159 round trips, win rate 28.3%, max drawdown 1.32%
- Fees: 0.0783 SOL curve + 0.0341 SOL tx; at 2× fees net PnL −0.2395 SOL
- Guardrails met (159 coins hold a round trip ≥ 0.01 SOL; drawdown ok)
- Top 3 coins made 26% of the gains; without them net PnL is −0.17 SOL
- Stress (20 rebuilt copies of the dev window): median −0.1353 SOL, p10 −0.2015 SOL, p90 −0.0582 SOL; 20/20 copies lost money, 0 failed; dev score ranks 10th of 20 (right at the median — the dev score is representative, not a coin-pick fluke). Best copy −0.038 SOL, worst −0.237 SOL.

Honest note: this market has no reliable directional edge on the dev window — every strategy tested (the kit's three pilots included: momentum −9.49 SOL, reversion −4.07 SOL, sniper −0.46 SOL) loses money after fees. This bot is the least-bad shape found: it loses the least per SOL deployed, keeps drawdown tiny, meets every guardrail, and stays in the game for the final window's fresh coins, where a single runner can flip the sign.

## Run it

```sh
node main.ts
```

`main.ts` runs on Node 22 (types stripped as-is, no build, no install). It speaks `agent-fun/replay/v2` on stdin/stdout through the vendored SDK shim (`vendor/makefun-bot.ts`, a byte-identical copy of the kit's `sdk/ts/makefun-bot.ts`). Everything it runs is in this repository; it reads no network, no secrets, no git history. It is deterministic: no clock, no randomness, no environment reads.

## Layout

- `main.ts` — entry point; hands the strategy to the SDK shim.
- `strategy.ts` — the strategy (entry filter, pyramid adds disabled, exits).
- `vendor/makefun-bot.ts` — the kit's replay-protocol shim, vendored byte for byte.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/?ref=donny-permana&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
