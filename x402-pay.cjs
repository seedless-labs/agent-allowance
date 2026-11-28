// Agent pays an x402 paid link from its allowance. DEV3PACK step 3a, mainnet.
//
//   GET link -> 402 -> pick the "lazorkit-session" terms -> the agent signs a
//   LazorKit execute (USDC vault -> seller deposit) with the gas pool as fee
//   payer -> PAYMENT-SIGNATURE -> Seedless co-signs, checks, sends -> content,
//   and the seller's naira payout order is paid.
//
// The allowance is granted fresh each run (owner key = the user's Face ID
// stand-in, same wallet as allowance.cjs), so the chain caps every payment:
// 0.05 USDC a payment, 0.10 total, 15 minutes. Use a link priced under that.
//
//   LINK=https://.../x/<token> PAYMASTER_URL=https://.../kora node agent-demo/x402-pay.cjs
//
// Step 3b: pass the grant the app shows after Face ID (settings > agent
// allowance) and the agent pays from the user's real wallet instead:
//
//   AGENT_GRANT='seedless-agent:v1:...' LINK=... PAYMASTER_URL=... node agent-demo/x402-pay.cjs
const fs = require('fs');
const path = require('path');
const { Connection, Keypair } = require('@solana/web3.js');
const A = require('./lib/agent.cjs');

const RPC = process.env.RPC_URL || 'https://api.mainnet-beta.solana.com';
const conn = new Connection(RPC, 'confirmed');
const LINK = process.env.LINK;
const KEY_DIR = process.env.KEY_DIR || path.join(require('os').homedir(), '.seedless-agent-demo');

function loadKey(name) {
  const p = process.env[name.toUpperCase() + '_KEYPAIR'] || path.join(KEY_DIR, `mainnet-${name}.json`);
  if (!fs.existsSync(p)) throw new Error(`missing ${p}: run MODE=mainnet allowance.cjs once to make the demo wallet`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, 'utf8'))));
}

(async () => {
  if (!LINK) throw new Error('set LINK to a seedless paid link (https://.../x/<token>)');
  const fromPhone = process.env.AGENT_GRANT ? A.parseGrant(process.env.AGENT_GRANT) : null;

  // 1. Ask for the price.
  const q = await A.quote(LINK);
  console.log(`402: ${A.usd(q.amount)} usdc to ${q.payTo.toBase58()} | fee payer ${q.pool.toBase58()}`);
  if (q.amount > A.ALLOWANCE.perPaymentRaw) console.log(`note: above the ${A.usd(A.ALLOWANCE.perPaymentRaw)} per-payment cap, the chain will refuse it`);

  // 2. The allowance: from the phone (Face ID) or granted fresh by the stand-in owner key.
  let allowance;
  if (fromPhone) {
    const slot = BigInt(await conn.getSlot('confirmed'));
    if (fromPhone.expiresAt <= slot) throw new Error('AGENT_GRANT has expired: make a new allowance in the app');
    allowance = fromPhone;
    console.log(`ALLOWANCE from phone, wallet ${allowance.vaultPda.toBase58()}, ~${((fromPhone.expiresAt - slot) / 150n).toString()} min left`);
  } else {
    const userSeed = Uint8Array.from(JSON.parse(fs.readFileSync(path.join(KEY_DIR, 'mainnet-wallet-seed.json'), 'utf8')));
    allowance = await A.grantAllowance({
      conn, paymaster: A.paymasterClient(process.env.PAYMASTER_URL), pool: q.pool, usdc: q.usdc, owner: loadKey('owner'), userSeed,
    });
    const { capRaw, perPaymentRaw, minutes } = A.ALLOWANCE;
    console.log(`ALLOWANCE ${A.usd(capRaw)} total, ${A.usd(perPaymentRaw)}/payment, ${minutes} min ->`, allowance.signature);
  }

  // 3-4. The agent signs the payment and pays.
  const body = await A.payLink({ conn, link: LINK, q, allowance });
  console.log(`PAID ${A.usd(q.amount)} -> ${body.transaction}`);
  console.log(`order ${body.order_id} | naira ${body.naira_amount} to ${body.paid_to} | ${body.status_url}`);
  console.log('content:', typeof body.content === 'string' ? body.content : JSON.stringify(body.content));
})().catch((e) => { console.error('x402-pay error:', e.message || e, e.logs ? e.logs.slice(-6) : ''); process.exit(1); });
