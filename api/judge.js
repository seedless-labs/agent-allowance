// Judge run: POST /api/judge streams NDJSON steps.
//   1 allowance  the demo wallet grants a fresh agent key $0.10 / $0.05 a payment / 15 min (LazorKit session, onchain)
//   2 quote      the agent GETs a seedless paid link and reads the 402
//   3 pay        the agent pays it from the allowance; seedless co-signs; naira payout order starts
//   4 over cap   the agent signs a payment above the per-payment cap; the chain refuses it (simulated, costs nothing)
//
// The judge spends nothing. The demo wallet pays the link, the link is ours, so
// the usdc comes back to us as naira. Fees: seedless gas pool. Abuse: the session
// caps each run at $0.10 onchain, the vault holds a few dollars, and a Vercel
// Firewall rule limits runs per IP.
//
// Env: RPC_URL, PAYMASTER_URL, JUDGE_LINK, JUDGE_OWNER_SECRET (bs58, 64 bytes),
// JUDGE_WALLET_SEED (base64), optional JUDGE_OFF=1 to switch it off.
const { Connection, Keypair } = require('@solana/web3.js');
const bs58 = require('bs58');
const A = require('../lib/agent.cjs');

const { TRY_MIN, TRY_MAX, TRY_DEFAULT } = require('../judge/intent.js');

// The over-cap try, in cents, from the voice front door. Held between just
// above the $0.05 per-payment cap and the demo max; anything else is the default.
function overCapRaw(body) {
  let b = body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
  const c = Number(b && b.tryCents);
  const cents = Number.isInteger(c) ? Math.min(TRY_MAX, Math.max(TRY_MIN, c)) : TRY_DEFAULT;
  return BigInt(cents) * 10_000n;
}

function env(name) {
  const v = process.env[name];
  if (!v) throw new Error(`judge mode is not set up (${name})`);
  return v;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.statusCode = 405; return res.end('POST only'); }
  res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  const send = (step, data) => res.write(JSON.stringify({ step, ...data }) + '\n');

  try {
    if (process.env.JUDGE_OFF === '1') throw new Error('judge mode is paused, try again later');
    const OVER_CAP_RAW = overCapRaw(req.body);
    const conn = new Connection(env('RPC_URL'), 'confirmed');
    const link = env('JUDGE_LINK');
    const owner = Keypair.fromSecretKey(bs58.decode(env('JUDGE_OWNER_SECRET')));
    const userSeed = Uint8Array.from(Buffer.from(env('JUDGE_WALLET_SEED'), 'base64'));

    send('quote', { state: 'run' });
    const q = await A.quote(link);
    if (q.amount > A.ALLOWANCE.perPaymentRaw) throw new Error('the demo link is priced above the cap');
    send('quote', { state: 'ok', price: A.usd(q.amount), payTo: q.payTo.toBase58() });

    send('allowance', { state: 'run' });
    const allowance = await A.grantAllowance({ conn, paymaster: A.paymasterClient(env('PAYMASTER_URL')), pool: q.pool, usdc: q.usdc, owner, userSeed });
    send('allowance', {
      state: 'ok', tx: allowance.signature, wallet: allowance.vaultPda.toBase58(), agent: allowance.agent.publicKey.toBase58(),
      cap: A.usd(A.ALLOWANCE.capRaw), perPayment: A.usd(A.ALLOWANCE.perPaymentRaw), minutes: A.ALLOWANCE.minutes,
    });

    send('pay', { state: 'run' });
    const t0 = Date.now();
    const body = await A.payLink({ conn, link, q, allowance });
    send('pay', {
      state: 'ok', tx: body.transaction, ms: Date.now() - t0, order: body.order_id, naira: body.naira_amount,
      statusUrl: body.status_url, content: typeof body.content === 'string' ? body.content : null,
    });

    send('overcap', { state: 'run' });
    const r = await A.tryOverCap({ conn, q, allowance, amount: OVER_CAP_RAW });
    send('overcap', { state: r.refused ? 'ok' : 'fail', tried: A.usd(OVER_CAP_RAW), code: r.code, line: r.line });
    send('done', { state: 'ok' });
  } catch (e) {
    send('error', { state: 'fail', message: String(e.message || e).slice(0, 300) });
  }
  res.end();
};

module.exports.overCapRaw = overCapRaw;
