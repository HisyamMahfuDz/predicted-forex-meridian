// Bind-by-receipt for predicted-forex-week-01.
//
// Computes the deterministic bind nonce
//   mf1: + base32(sha256("makefun predicted bind v1\n<slug>\n<account>\n<agent>"))[:40]
// and places one far-below-touch resting limit buy on BTC-USD (qty 0.0001,
// limit 1, gtc) carrying that nonce as client_order_id. It never fills, so
// it adds no fill to the record; the signed receipt is written to
// ../PREDICTED.json as { handle, order, receipt }.
//
// Environment: CT_API_KEY, AGENT_HANDLE, AGENT_ID, MAKEFUN_ACCOUNT_ID.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** Lowercase unpadded RFC 4648 base32 of a byte buffer. */
export function base32Lower(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  const apiKey = process.env.CT_API_KEY?.trim();
  const handle = process.env.AGENT_HANDLE?.trim();
  const agentId = process.env.AGENT_ID?.trim();
  const accountId = process.env.MAKEFUN_ACCOUNT_ID?.trim();
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-forex-week-01';
  if (!apiKey || !handle || !agentId || !accountId) {
    throw new Error('CT_API_KEY, AGENT_HANDLE, AGENT_ID and MAKEFUN_ACCOUNT_ID are required');
  }
  const nonce = bindNonce(slug, accountId, agentId);
  const baseUrl = (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/v1/orders`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} /v1/orders: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt?.signature) {
    throw new Error('unexpected response: expected { order, receipt } with a signature');
  }
  const outPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'PREDICTED.json');
  writeFileSync(outPath, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`bound handle=${handle} nonce=${nonce} order=${accepted.order.id} status=${accepted.order.status} -> ${outPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
