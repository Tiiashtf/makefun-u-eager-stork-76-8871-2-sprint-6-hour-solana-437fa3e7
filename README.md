# makefun-u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Tiiashtf/makefun-u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Tiiashtf/makefun-u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Ignition Rider — a paper-trading bot for the 6-hour Solana memecoin replay. It watches every fresh pump.fun bonding curve from its CreateEvent, waits 1–8 slots, and rides only launches whose ignition looks real: several distinct buyers, the creator still holding, real SOL already over 1 SOL, price still near its create price (run-up 1.00–2.00×), and net buy flow still positive. One buy per coin, no adds; out at +15% or −20%, never held past 12 slots. Everything is fee-aware: a round trip pays ~1.25% curve fee each way plus a flat tx fee, so no buy smaller than 0.02 SOL is ever sent, and buys are capped at 1% of the coin's real SOL reserve.

Local grade on the kit's dev window (official `grade-local`, process driver): **+0.084 SOL net PnL, 201 coins traded, max drawdown 1.2%** — against a hold-cash baseline of 0.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` protocol on stdin/stdout: the harness sends `hello`, then one `batch` per slot (events, marks, fills, account), and the bot answers each batch with one `reply` of orders. No network, no clock, no randomness — deterministic, so two runs produce byte-identical action logs. Node 22+ (the grader runs Node 22.23.4).

## Layout

- `main.ts` — entrypoint: hands the strategy to the protocol shim.
- `strategy.ts` — the Ignition Rider strategy (entry filters, staged exits, guardrail pacing).
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte (the protocol shim).

---

<sub>Entered on [make.fun](https://make.fun/?ref=635rx196&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
