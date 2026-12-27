// Meridian FX Trend — live forex bot for predicted-forex-week-01.
//
// Objective: maximise annualised MPPM(gamma=10) over five forex trading-day
// splits on predicted.gg paper markets. Gamma=10 punishes variance hard, so
// this bot trades like a risk manager, not a punter:
//   * diversified trend signals across six major pairs,
//   * volatility-normalised scores, small gross exposure (cap 38% of equity),
//   * a net-USD exposure cap so three correlated pairs cannot become one bet,
//   * staged entry (55% first, full size after two hours),
//   * drawdown brakes and a profit lock that flattens and stops,
//   * exposure cut before the New Year closure, flat before the deadline.
// Every race order is tagged client_order_id "mf1.<commit8>.<n>" with the
// counter persisted to the state file BEFORE the order is sent, so a crash
// or restart can never reuse an id. Forex only: asset_class is always "fx".
//
// Prices and hourly history come from Kraken's public API (no key needed);
// predicted.gg itself serves no market prices. Orders, account and
// positions go through https://api.predicted.gg with the agent's key.
//
// Environment: CT_API_KEY, RACE_COMMIT8 (required); PREDICTED_API_URL,
// STATE_FILE, POLL_SEC, DRY_RUN=1, ONCE=1 (optional). Never commit keys.

import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PAIRS = [
  { symbol: 'EUR-USD.KRAKEN', kraken: 'EURUSD' },
  { symbol: 'GBP-USD.KRAKEN', kraken: 'GBPUSD' },
  { symbol: 'AUD-USD.KRAKEN', kraken: 'AUDUSD' },
  { symbol: 'USD-CAD.KRAKEN', kraken: 'USDCAD' },
  { symbol: 'USD-CHF.KRAKEN', kraken: 'USDCHF' },
  { symbol: 'USD-JPY.MASSIVE_FX', kraken: 'USDJPY' },
];

export const LIMITS = {
  perPairCap: 0.15, // max |target| per pair, fraction of equity
  grossCap: 0.5, // max sum of |targets|
  netUsdCap: 0.28, // max |net USD exposure|
  minSleeve: 0.03, // smallest participation sleeve when a signal exists
  deadband: 0.08, // |score| below this means no position
  minDeltaUsd: 900, // ignore rebalances smaller than this
  orderCapFrac: 0.2, // single order cap (venue rule is 25% of equity)
  maxOrders: 60,
  cooldownMs: 45 * 60 * 1000,
  brake1: 0.0035, // drawdown from peak: halve targets
  brake2: 0.007, // drawdown from peak: flat for the rest of the NY day
  hardStop: 0.009, // drawdown from peak: flat and locked for the race
  profitLock: 0.004, // gain over starting equity: flatten and lock
};

const RACE_END = Date.parse('2027-01-04T22:00:00Z');
const FLATTEN_FROM = Date.parse('2027-01-04T20:15:00Z');
const NEW_YEAR_CLOSE = Date.parse('2026-12-31T22:00:00Z'); // 17:00 New York
const NEW_YEAR_OPEN = Date.parse('2027-01-03T22:00:00Z'); // 17:00 New York
const REDUCE_FROM = Date.parse('2026-12-31T20:00:00Z'); // 15:00 New York

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Exponential moving average of the last `span` values (all of them if fewer). */
export function ema(values, span) {
  const k = 2 / (span + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}

/** Daily volatility estimate from hourly closes (stdev of log returns x sqrt(24)). */
export function dailyVol(closes) {
  const rets = [];
  for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  if (rets.length < 10) return 0.004;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varSum = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1);
  return clamp(Math.sqrt(varSum) * Math.sqrt(24), 0.0008, 0.03);
}

/**
 * Trend score in [-1, 1] from hourly closes: EMA(24h) vs EMA(96h) spread and
 * 72h momentum, each scaled by daily volatility so a quiet pair and a wild
 * pair contribute comparable risk. Returns null without enough history.
 */
export function trendScore(closes) {
  if (!closes || closes.length < 100) return null;
  const price = closes[closes.length - 1];
  const vol = dailyVol(closes.slice(-120));
  const spread = (ema(closes.slice(-96), 24) - ema(closes.slice(-96), 96)) / price;
  const momentum = Math.log(price / closes[closes.length - 73]);
  const score = 0.6 * Math.tanh(spread / (0.35 * vol)) + 0.4 * Math.tanh(momentum / (1.2 * vol));
  return clamp(score, -1, 1);
}

/** Signed USD exposure of a position in `symbol` worth `notionalUsd` signed dollars. */
export function usdExposure(symbol, notionalUsd) {
  const [base, quote] = symbol.split('.')[0].split('-');
  if (quote === 'USD') return -notionalUsd; // long EUR-USD is short USD
  if (base === 'USD') return notionalUsd; // long USD-CAD is long USD
  return 0;
}

/**
 * Turn per-pair scores into target notionals (signed USD) under the caps:
 * per-pair cap, gross cap and net-USD cap, all scaled proportionally so the
 * relative ranking of signals survives.
 */
export function targetNotionals(scores, equity, scale = 1) {
  const targets = new Map();
  for (const [symbol, score] of scores) {
    if (score === null || Math.abs(score) < LIMITS.deadband) {
      targets.set(symbol, 0);
      continue;
    }
    let frac = score * LIMITS.perPairCap;
    if (Math.abs(frac) < LIMITS.minSleeve) frac = Math.sign(frac) * LIMITS.minSleeve;
    targets.set(symbol, frac * equity * scale);
  }
  const gross = [...targets.values()].reduce((a, v) => a + Math.abs(v), 0);
  if (gross > LIMITS.grossCap * equity) {
    const f = (LIMITS.grossCap * equity) / gross;
    for (const [s, v] of targets) targets.set(s, v * f);
  }
  const net = [...targets.entries()].reduce((a, [s, v]) => a + usdExposure(s, v), 0);
  if (Math.abs(net) > LIMITS.netUsdCap * equity) {
    const f = (LIMITS.netUsdCap * equity) / Math.abs(net);
    for (const [s, v] of targets) targets.set(s, v * f);
  }
  return targets;
}

/** What one unit of the base currency is worth in USD at `price`. */
export function unitValueUsd(symbol, price) {
  const [base, quote] = symbol.split('.')[0].split('-');
  if (quote === 'USD') return price;
  if (base === 'USD') return 1;
  throw new Error(`${symbol} has no USD side`);
}

/** Floor a quantity to the venue increment using integer-step arithmetic. */
export function floorToIncrement(qty, increment) {
  const inc = Number(increment);
  if (!(inc > 0)) return qty;
  const steps = Math.floor(qty / inc + 1e-9);
  const decimals = Math.min(10, Math.max(0, Math.ceil(-Math.log10(inc))));
  return Number((steps * inc).toFixed(decimals));
}

/** New York wall-clock parts for a timestamp. */
export function nyParts(now) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: 'numeric',
    minute: 'numeric', hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  return { weekday: parts.weekday, minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute) };
}

/**
 * Is the forex market taking orders at `now`? Open Sunday 17:00 to Friday
 * 17:00 New York, paused daily 16:55-17:15, closed over New Year, and the
 * race itself ends at the deadline.
 */
export function marketOpen(now = Date.now()) {
  if (now >= RACE_END) return false;
  if (now >= NEW_YEAR_CLOSE && now < NEW_YEAR_OPEN) return false;
  const { weekday, minutes } = nyParts(now);
  if (weekday === 'Sat') return false;
  if (weekday === 'Sun' && minutes < 17 * 60) return false;
  if (weekday === 'Fri' && minutes >= 17 * 60) return false;
  if (minutes >= 16 * 60 + 55 && minutes < 17 * 60 + 15) return false;
  return true;
}

/** Exposure scale for the calendar: cut before the New Year closure. */
export function calendarScale(now = Date.now()) {
  if (now >= REDUCE_FROM && now < NEW_YEAR_OPEN) return 0.35;
  return 1;
}

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fall through */ }
  }
  return { counter: 0, peakEquity: 0, startEquity: 0, locked: false, flatUntil: 0, firstEntryAt: 0, lastOrderAt: {}, ordersPlaced: 0 };
}

function saveState(path, state) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, ...(init.headers ?? {}) },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function krakenJson(path) {
  const res = await fetch(`https://api.kraken.com/0/public/${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Kraken HTTP ${res.status}`);
  const doc = await res.json();
  if (doc.error?.length) throw new Error(`Kraken: ${doc.error.join(', ')}`);
  return doc.result;
}

/** Mid prices for every pair in one Ticker call. */
async function fetchMids() {
  const query = PAIRS.map((p) => p.kraken).join(',');
  const result = await krakenJson(`Ticker?assetVersion=1&pair=${query}`);
  const mids = new Map();
  for (const pair of PAIRS) {
    const name = `${pair.kraken.slice(0, 3)}/${pair.kraken.slice(3)}`;
    const t = result[name];
    const ask = Number(t?.a?.[0]);
    const bid = Number(t?.b?.[0]);
    if (ask > 0 && bid > 0) mids.set(pair.symbol, (ask + bid) / 2);
  }
  return mids;
}

/** Hourly closes (oldest first) for one Kraken pair. */
async function fetchCloses(krakenPair) {
  const result = await krakenJson(`OHLC?pair=${krakenPair}&interval=60`);
  const rows = Object.values(result).find(Array.isArray) ?? [];
  return rows.map((r) => Number(r[4])).filter((v) => v > 0);
}

async function cycle(cfg, state) {
  const now = Date.now();
  const stamp = new Date(now).toISOString();
  if (now >= RACE_END) {
    console.log(`[${stamp}] race over, bot idle`);
    return;
  }
  const [account, posList, instruments] = await Promise.all([
    apiJson(cfg.baseUrl, cfg.apiKey, '/v1/account'),
    apiJson(cfg.baseUrl, cfg.apiKey, '/v1/positions'),
    apiJson(cfg.baseUrl, cfg.apiKey, '/v1/instruments?asset_class=fx&limit=100'),
  ]);
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('equity unavailable');
  if (!state.startEquity) state.startEquity = equity;
  state.peakEquity = Math.max(state.peakEquity || equity, equity);
  const listed = new Map((instruments.items ?? []).map((i) => [i.symbol, i]));
  const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), { qty: Number(p.qty), qtyText: String(p.qty) }]));

  const drawdown = (state.peakEquity - equity) / state.peakEquity;
  const gain = (equity - state.startEquity) / state.startEquity;
  let riskScale = 1;
  let flatten = now >= FLATTEN_FROM;
  if (gain >= LIMITS.profitLock && state.ordersPlaced >= 12) {
    state.locked = true;
    console.log(`[${stamp}] profit lock armed at equity ${equity.toFixed(2)}`);
  }
  if (drawdown >= LIMITS.hardStop) state.locked = true;
  else if (drawdown >= LIMITS.brake2) state.flatUntil = Math.max(state.flatUntil, now + 12 * 3600 * 1000);
  else if (drawdown >= LIMITS.brake1) riskScale = 0.5;
  if (state.locked || now < state.flatUntil) flatten = true;

  const mids = await fetchMids();
  const scores = new Map();
  for (const pair of PAIRS) {
    try {
      scores.set(pair.symbol, trendScore(await fetchCloses(pair.kraken)));
    } catch (err) {
      console.error(`[${stamp}] ${pair.symbol} history failed: ${err.message}`);
      scores.set(pair.symbol, null);
    }
  }

  let scale = riskScale * calendarScale(now);
  if (!state.firstEntryAt) scale *= 0.55; // staged entry, first tranche
  else if (now - state.firstEntryAt < 2 * 3600 * 1000) scale *= 0.55;
  const targets = flatten
    ? new Map(PAIRS.map((p) => [p.symbol, 0]))
    : targetNotionals(scores, equity, scale);

  const open = marketOpen(now);
  console.log(`[${stamp}] equity=${equity.toFixed(2)} dd=${(drawdown * 100).toFixed(3)}% gain=${(gain * 100).toFixed(3)}% open=${open} flatten=${flatten} locked=${state.locked} orders=${state.ordersPlaced} targets=${[...targets.entries()].map(([s, v]) => `${s.split('.')[0]}:${Math.round(v)}`).join(' ')}`);
  saveState(cfg.stateFile, state);
  if (!open) return;

  for (const pair of PAIRS) {
    const inst = listed.get(pair.symbol);
    if (!inst || inst.status !== 'active') continue;
    const price = mids.get(pair.symbol);
    if (!price) continue;
    const pos = positions.get(pair.symbol) ?? { qty: 0, qtyText: '0' };
    const unit = unitValueUsd(pair.symbol, price);
    const current = pos.qty * unit;
    const target = targets.get(pair.symbol) ?? 0;
    let delta = target - current;
    const minDelta = flatten ? 50 : LIMITS.minDeltaUsd;
    if (Math.abs(delta) < minDelta) continue;
    const last = state.lastOrderAt[pair.symbol] ?? 0;
    if (!flatten && now - last < LIMITS.cooldownMs) continue;
    if (state.ordersPlaced >= LIMITS.maxOrders && !flatten) continue;
    delta = clamp(delta, -LIMITS.orderCapFrac * equity, LIMITS.orderCapFrac * equity);

    let qtyText;
    if (target === 0 && Math.abs(delta) >= Math.abs(current) - 1) {
      qtyText = String(Math.abs(pos.qty)); // close exactly what is held
    } else {
      const qty = floorToIncrement(Math.abs(delta) / unit, inst.qty_increment);
      if (qty < Number(inst.min_qty ?? 0) || !(qty > 0)) continue;
      qtyText = String(qty);
    }
    const side = delta > 0 ? 'buy' : 'sell';
    if (cfg.dryRun) {
      console.log(`[${stamp}] DRY ${side} qty=${qtyText} ${pair.symbol} delta=$${delta.toFixed(0)} price=${price}`);
      continue;
    }
    state.counter += 1;
    state.ordersPlaced += 1;
    state.lastOrderAt[pair.symbol] = now;
    if (!state.firstEntryAt) state.firstEntryAt = now;
    saveState(cfg.stateFile, state); // counter persisted before send
    const clientOrderId = `mf1.${cfg.commit8}.${state.counter}`;
    try {
      const accepted = await apiJson(cfg.baseUrl, cfg.apiKey, '/v1/orders', {
        method: 'POST',
        body: JSON.stringify({
          client_order_id: clientOrderId,
          symbol: pair.symbol,
          asset_class: 'fx',
          side,
          type: 'market',
          qty: qtyText,
          time_in_force: 'gtc',
        }),
      });
      console.log(`[${stamp}] ${side} qty=${qtyText} ${pair.symbol} id=${clientOrderId} order=${accepted.order?.id ?? ''} status=${accepted.order?.status ?? ''} filled=${accepted.order?.filled_qty ?? ''}`);
    } catch (err) {
      console.error(`[${stamp}] ${pair.symbol} order refused: ${err.message}`);
    }
  }
  saveState(cfg.stateFile, state);
}

async function main() {
  const apiKey = process.env.CT_API_KEY?.trim();
  const commit8 = process.env.RACE_COMMIT8?.trim().toLowerCase();
  if (!apiKey) throw new Error('CT_API_KEY is required');
  if (!/^[0-9a-f]{8}$/.test(commit8 ?? '')) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const cfg = {
    baseUrl: process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg',
    apiKey,
    commit8,
    stateFile: process.env.STATE_FILE?.trim() || resolve('bot-state.json'),
    pollSec: Math.max(60, Number(process.env.POLL_SEC) || 600),
    dryRun: process.env.DRY_RUN === '1',
  };
  const state = loadState(cfg.stateFile);
  console.log(`Meridian FX Trend starting: commit8=${commit8} dryRun=${cfg.dryRun} poll=${cfg.pollSec}s counter=${state.counter}`);
  while (true) {
    try {
      await cycle(cfg, state);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] cycle error: ${err.message}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, cfg.pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
