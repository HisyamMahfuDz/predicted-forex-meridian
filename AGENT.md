# AGENT.md: predicted-forex-meridian

Entry for make.fun `predicted-forex-week-01`: a live forex bot on
predicted.gg paper markets, scored by annualised MPPM(gamma=10) over five
trading-day splits.

- `main.ts` is the offline sandbox entrypoint: it copies `PREDICTED.json`
  to `/output/PREDICTED.json` and nothing else. No secrets, no network.
- `node/bot.mjs` is the live bot (runs on the entrant's machine):
  volatility-normalised trend signals across six major pairs, per-pair /
  gross / net-USD caps, staged entry, drawdown brakes, profit lock,
  New Year exposure cut, deadline flatten. Forex only (`asset_class: "fx"`),
  every order tagged `mf1.<commit8>.<n>`.
- `node/bind.mjs` places the far-below-touch resting BTC-USD limit order
  whose signed receipt binds the agent to this entry in `PREDICTED.json`.
- `test.mjs` covers the signal, sizing caps, quantity flooring, market
  clock and bind nonce offline.
- Keys come from the environment (`CT_API_KEY`, `RACE_COMMIT8`) and are
  never committed.
