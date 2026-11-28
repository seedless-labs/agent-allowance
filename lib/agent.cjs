// Shared agent logic for x402-pay.cjs (CLI) and api/judge.js (judge page).
//
// grantAllowance: the stand-in owner key (the user's Face ID in the app)
// grants a capped, time-limited LazorKit session to a fresh agent key.
// payLink: the agent pays a seedless x402 paid link from that session.
// tryOverCap: the agent signs a payment above the cap and the chain refuses it
// (simulated, so the refusal costs nothing).
const { Keypair, PublicKey, Transaction } = require('@solana/web3.js');
const spl = require('@solana/spl-token');
const bs58 = require('bs58');
const { LazorKitClient, Actions, ed25519, session } = require('../lazor.cjs');

const SESSION_KIND = 'lazorkit-session';
// Mirror of JUDGE_ALLOWANCE in src/utils/agentAllowance.ts.
const ALLOWANCE = { capRaw: 100_000n, perPaymentRaw: 50_000n, minutes: 15 };
const SEED_MINT = new PublicKey('FYt532fCsCuoHd9aaX5QN7pZLUTiSXwEjhBmZijgBAGS');
const USDT_MINT = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb');

const b64json = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
const usd = (raw) => `$${(Number(raw) / 1e6).toFixed(2)}`;

function paymasterClient(url) {
  if (!url) throw new Error('PAYMASTER_URL not set (seedless-api /kora)');
  return async (method, params) => {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await res.json();
    if (body.error) throw new Error(`paymaster ${method}: ${body.error.message}`);
    return body.result;
  };
}

// Mirror of parseAgentGrant in src/utils/agentAllowance.ts.
function parseGrant(raw) {
  const PREFIX = 'seedless-agent:v1:';
  const g = raw.trim();
  if (!g.startsWith(PREFIX)) throw new Error('AGENT_GRANT is not a seedless agent grant');
  const parts = g.slice(PREFIX.length).split(':');
  if (parts.length !== 5) throw new Error('AGENT_GRANT is incomplete');
  const [walletPda, vaultPda, sessionPda, slot, secret] = parts;
  if (!/^\d+$/.test(slot)) throw new Error('AGENT_GRANT expiry is not a slot');
  const sk = bs58.decode(secret);
  if (sk.length !== 64) throw new Error('AGENT_GRANT secret is the wrong length');
  return {
    walletPda: new PublicKey(walletPda), vaultPda: new PublicKey(vaultPda), sessionPda: new PublicKey(sessionPda),
    expiresAt: BigInt(slot), agent: Keypair.fromSecretKey(Uint8Array.from(sk)),
  };
}

async function wire(conn, ixs, feePayer, signers) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = feePayer;
  tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
  for (const s of signers) tx.partialSign(s);
  return tx.serialize({ requireAllSignatures: false }).toString('base64');
}

// GET the link and pick the allowance terms out of the 402.
async function quote(link) {
  const first = await fetch(link, { headers: { accept: 'application/json' } });
  if (first.status !== 402) throw new Error(`expected 402, got ${first.status}: ${await first.text()}`);
  const challenge = await first.json();
  const terms = challenge.accepts?.find((a) => a.extra?.kind === SESSION_KIND);
  if (!terms) throw new Error('this link does not take allowance payments yet');
  return {
    challenge, terms, amount: BigInt(terms.amount), usdc: new PublicKey(terms.asset),
    pool: new PublicKey(terms.extra.feePayer), payTo: new PublicKey(terms.payTo),
  };
}

async function grantAllowance({ conn, paymaster, pool, usdc, owner, userSeed }) {
  const client = new LazorKitClient(conn);
  const w = await client.createWallet({ payer: pool, userSeed, owner: { type: 'ed25519', publicKey: owner.publicKey } });
  // First run on a fresh demo wallet: create it onchain (pool pays the rent, once).
  if (!(await conn.getAccountInfo(w.walletPda))) {
    const made = await paymaster('signAndSendTransaction', { transaction: await wire(conn, w.instructions, pool, []) });
    await conn.confirmTransaction(made.signature || made, 'confirmed');
  }
  const agent = Keypair.generate();
  const expiresAt = BigInt(await conn.getSlot()) + BigInt(ALLOWANCE.minutes) * 150n;
  const s = await client.createSession({
    payer: pool, walletPda: w.walletPda, adminSigner: ed25519(owner.publicKey), sessionKey: agent.publicKey, expiresAt,
    actions: [
      Actions.programWhitelist(spl.TOKEN_PROGRAM_ID),
      Actions.tokenMaxPerTx({ mint: usdc, max: ALLOWANCE.perPaymentRaw }),
      Actions.tokenLimit({ mint: usdc, remaining: ALLOWANCE.capRaw }),
      Actions.solMaxPerTx(0n), Actions.solLimit(0n),
      ...[SEED_MINT, USDT_MINT].map((m) => Actions.tokenLimit({ mint: m, remaining: 0n })),
    ],
  });
  const granted = await paymaster('signAndSendTransaction', { transaction: await wire(conn, s.instructions, pool, [owner]) });
  const signature = granted.signature || granted;
  await conn.confirmTransaction(signature, 'confirmed');
  return { walletPda: w.walletPda, vaultPda: w.vaultPda, sessionPda: s.sessionPda, agent, expiresAt, signature };
}

// The agent signs a USDC transfer vault -> payTo from the session. A fresh
// deposit address has no USDC account; the pool may fund that one create.
async function signTransfer({ conn, pool, usdc, payTo, amount, allowance }) {
  const client = new LazorKitClient(conn);
  const vaultAta = spl.getAssociatedTokenAddressSync(usdc, allowance.vaultPda, true);
  const payToAta = spl.getAssociatedTokenAddressSync(usdc, payTo, true);
  const ixs = [];
  if (!(await conn.getAccountInfo(payToAta))) ixs.push(spl.createAssociatedTokenAccountIdempotentInstruction(pool, payToAta, payTo, usdc));
  const ex = await client.execute({
    payer: pool, walletPda: allowance.walletPda, signer: session(allowance.sessionPda, allowance.agent.publicKey),
    instructions: [spl.createTransferInstruction(vaultAta, payToAta, allowance.vaultPda, amount)],
  });
  ixs.push(...ex.instructions);
  return wire(conn, ixs, pool, [allowance.agent]);
}

async function payLink({ conn, link, q, allowance }) {
  const transaction = await signTransfer({ conn, ...q, allowance });
  const header = b64json({ x402Version: 2, resource: q.challenge.resource, accepted: q.terms, payload: { transaction } });
  const paid = await fetch(link, { headers: { accept: 'application/json', 'PAYMENT-SIGNATURE': header } });
  const body = await paid.json().catch(() => ({}));
  if (paid.status !== 200) throw new Error(`pay ${paid.status}: ${body.message || body.error || JSON.stringify(body)}`);
  return body;
}

// Simulate an over-cap payment. Nothing is sent. Returns the program's refusal.
async function tryOverCap({ conn, q, allowance, amount }) {
  const transaction = await signTransfer({ conn, ...q, amount, allowance });
  const sim = await conn._rpcRequest('simulateTransaction', [transaction, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }]);
  const v = sim.result?.value;
  if (!v) throw new Error(`simulate: ${sim.error?.message || 'no result'}`);
  const logs = v.logs || [];
  const line = logs.find((l) => /Error Code|custom program error|exceeded/i.test(l)) || '';
  const code = (JSON.stringify(v.err || '').match(/"Custom":(\d+)/) || [])[1];
  return { refused: !!v.err, code: code ? Number(code) : null, line, err: v.err };
}

module.exports = { ALLOWANCE, SESSION_KIND, usd, paymasterClient, parseGrant, quote, grantAllowance, payLink, tryOverCap };
