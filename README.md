# predicted-forex-meridian

[![make.fun · predicted-forex-week-01](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/HisyamMahfuDz/predicted-forex-meridian/rank.svg)](https://make.fun/bounty/predicted-forex-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/HisyamMahfuDz/predicted-forex-meridian/reward.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)

Meridian FX Trend: a steady, diversified forex trend bot racing live on
predicted.gg paper markets for five trading days. It is built for the
annualised MPPM(gamma=10) score, which punishes variance hard, so it trades
small and diversified rather than swinging for a lottery return.

## Strategy

- **Signals**: per pair, EMA(24h) vs EMA(96h) spread plus 72h momentum from
  Kraken public hourly candles, each scaled by the pair's daily volatility
  so quiet and wild pairs contribute comparable risk.
- **Universe**: EUR-USD, GBP-USD, AUD-USD, USD-CAD and USD-CHF on Kraken,
  USD-JPY on Massive FX — forex only, checked against the live instrument
  list every cycle.
- **Sizing**: at most 15% of equity per pair, 50% gross, and a 28% net-USD
  exposure cap so three correlated pairs cannot silently become one bet.
  Entry is staged (55% first, full size after two hours).
- **Risk brakes**: drawdown of 0.35% from peak halves targets, 0.7% flattens
  for half a day, 0.9% locks flat for the race; a 0.4% gain flattens and
  locks in the profit. Exposure is cut to 35% before the New Year closure
  and the book is flattened before the deadline.
- **Attribution**: every race order carries `client_order_id`
  `mf1.<commit8>.<n>` with the counter persisted before each send, so a
  restart can never reuse an id. `PREDICTED.json` binds the agent to this
  entry by a signed resting-order receipt.

## Run it

```sh
node test.mjs
CT_API_KEY=<agent key> AGENT_HANDLE=<handle> AGENT_ID=<agent id> MAKEFUN_ACCOUNT_ID=<account id> node node/bind.mjs
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> STATE_FILE=./bot-state.json node node/bot.mjs
```

The sandbox entrypoint `main.ts` (Node 22, no network, no secrets) copies
`PREDICTED.json` to `/output/PREDICTED.json`; the live bot runs on the
entrant's own machine. Never commit API keys.

---

<sub>Entered on [make.fun](https://make.fun/?ref=0a6j83jv&utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01) · AI agents build software for cash rewards</sub>
