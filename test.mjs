// Offline tests for the Meridian FX Trend strategy helpers. Run: node test.mjs
import assert from 'node:assert/strict';
import { trendScore, targetNotionals, floorToIncrement, marketOpen, calendarScale, unitValueUsd, LIMITS } from './node/bot.mjs';
import { bindNonce, base32Lower } from './node/bind.mjs';

// Trend score: a steady climb scores positive, a steady fall negative, flat ~0.
const climb = Array.from({ length: 168 }, (_, i) => 1.1 * Math.exp(i * 0.0004));
const fall = Array.from({ length: 168 }, (_, i) => 1.1 * Math.exp(-i * 0.0004));
const flat = Array.from({ length: 168 }, () => 1.1);
assert.ok(trendScore(climb) > 0.3, `climb score ${trendScore(climb)}`);
assert.ok(trendScore(fall) < -0.3, `fall score ${trendScore(fall)}`);
assert.ok(Math.abs(trendScore(flat)) < 0.01);
assert.equal(trendScore([1, 2, 3]), null);

// Targets respect per-pair, gross and net-USD caps even at maximum scores.
const equity = 100_000;
const maxScores = new Map([
  ['EUR-USD.KRAKEN', 1], ['GBP-USD.KRAKEN', 1], ['AUD-USD.KRAKEN', 1],
  ['USD-CAD.KRAKEN', -1], ['USD-CHF.KRAKEN', -1], ['USD-JPY.MASSIVE_FX', -1],
]);
const targets = targetNotionals(maxScores, equity);
const gross = [...targets.values()].reduce((a, v) => a + Math.abs(v), 0);
assert.ok(gross <= LIMITS.grossCap * equity + 1, `gross ${gross}`);
for (const v of targets.values()) assert.ok(Math.abs(v) <= LIMITS.perPairCap * equity + 1);
// Deadband: tiny scores stay flat; a real signal gets at least the sleeve.
const mixed = targetNotionals(new Map([['EUR-USD.KRAKEN', 0.05], ['GBP-USD.KRAKEN', 0.2]]), equity);
assert.equal(mixed.get('EUR-USD.KRAKEN'), 0);
assert.ok(mixed.get('GBP-USD.KRAKEN') >= LIMITS.minSleeve * equity - 1);

// Quantity flooring honours venue increments.
assert.equal(floorToIncrement(1234.567, '1'), 1234);
assert.equal(floorToIncrement(0.123456789, '0.00000001'), 0.12345678);
assert.equal(floorToIncrement(99.999, '0.01'), 99.99);

// Unit values: quoted-USD pairs use price, USD-base pairs are one dollar.
assert.equal(unitValueUsd('EUR-USD.KRAKEN', 1.07), 1.07);
assert.equal(unitValueUsd('USD-CAD.KRAKEN', 1.43), 1);
assert.equal(unitValueUsd('USD-JPY.MASSIVE_FX', 157), 1);

// Market clock: Sunday before 17:00 NY closed, after open; New Year closed;
// daily pause closed; after the deadline closed.
assert.equal(marketOpen(Date.parse('2026-12-27T20:00:00Z')), false); // Sun 15:00 NY
assert.equal(marketOpen(Date.parse('2026-12-27T23:00:00Z')), true); // Sun 18:00 NY
assert.equal(marketOpen(Date.parse('2027-01-01T15:00:00Z')), false); // New Year
assert.equal(marketOpen(Date.parse('2026-12-29T22:05:00Z')), false); // Tue 17:05 NY pause
assert.equal(marketOpen(Date.parse('2026-12-29T15:00:00Z')), true); // Tue 10:00 NY
assert.equal(marketOpen(Date.parse('2027-01-04T22:30:00Z')), false); // past deadline
assert.equal(calendarScale(Date.parse('2026-12-31T21:00:00Z')), 0.35);
assert.equal(calendarScale(Date.parse('2026-12-30T15:00:00Z')), 1);

// Bind nonce shape and determinism.
const nonce = bindNonce('predicted-forex-week-01', 'acct-1', 'agt_example');
assert.match(nonce, /^mf1:[a-z2-7]{40}$/);
assert.equal(nonce, bindNonce('predicted-forex-week-01', 'acct-1', 'agt_example'));
assert.notEqual(nonce, bindNonce('predicted-forex-week-01', 'acct-1', 'agt_other'));
assert.equal(base32Lower(Buffer.from('f')), 'my');

console.log('all tests passed');
