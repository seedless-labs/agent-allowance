// Agent allowance runner. Proves the DEV3PACK claim end to end:
//   grant allowance (capped + time-limited) -> agent pays -> agent pays -> over-cap REJECTED onchain.
//
// Two modes, same code path:
//   local   (default) solana-test-validator with the real LazorKit mainnet program cloned.
//           Test-USDC mint, airdropped SOL. Costs nothing. See README.md.
//   mainnet MODE=mainnet. Real USDC in the demo wallet vault, fees paid by the
//           Seedless paymaster (gas pool 8aGB...) through PAYMASTER_URL. Payments
//           go to PAYEE (our own address), so the money loops back.
//
// The caps mirror JUDGE_ALLOWANCE in src/utils/agentAllowance.ts (tested there):
// 0.10 USDC total, 0.05 per payment, 15 minutes, Token program only, zero SOL.
const fs = require('fs');
const path = require('path');
const {
  Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL,
} = require('@solana/web3.js');
const spl = require('@solana/spl-token');
const { LazorKitClient, Actions, ed25519, session } = require('./lazor.cjs');

const MODE = process.env.MODE === 'mainnet' ? 'mainnet' : 'local';
const RPC = process.env.RPC_URL || (MODE === 'mainnet' ? 'https://api.mainnet-beta.solana.com' : 'http://127.0.0.1:8899');
const conn = new Connection(RPC, 'confirmed');

const MAINNET_USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wBGGkZwyTDt1v');
const SEED_MINT = new PublicKey('FYt532fCsCuoHd9aaX5QN7pZLUTiSXwEjhBmZijgBAGS');
const USDT_MINT = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb');

const ALLOWANCE = { capRaw: 100_000n, perPaymentRaw: 50_000n, minutes: 15 };
const SLOTS_PER_MINUTE = 150n;

// Keys live outside the repo. Paths come from env; local mode makes throwaway ones in KEY_DIR.
const KEY_DIR = process.env.KEY_DIR || path.join(require('os').homedir(), '.seedless-agent-demo');

function keyFile(name) {
  const p = process.env[name.toUpperCase().replace(/-/g, '_') + '_KEYPAIR'] || path.join(KEY_DIR, `${MODE}-${name}.json`);
  if (fs.existsSync(p)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, 'utf8'))));
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const kp = Keypair.generate();
  fs.writeFileSync(p, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}

function allowanceActions(usdc) {
  return [
    Actions.programWhitelist(spl.TOKEN_PROGRAM_ID),
    Actions.tokenMaxPerTx({ mint: usdc, max: ALLOWANCE.perPaymentRaw }),
    Actions.tokenLimit({ mint: usdc, remaining: ALLOWANCE.capRaw }),
    Actions.solMaxPerTx(0n),
    Actions.solLimit(0n),
    ...[SEED_MINT, USDT_MINT].map((m) => Actions.tokenLimit({ mint: m, remaining: 0n })),
  ];
}

// ---- fee payment: local airdropped payer, or the Seedless paymaster on mainnet ----
async function paymasterCall(method, params) {
  const url = process.env.PAYMASTER_URL;
  if (!url) throw new Error('PAYMASTER_URL not set (seedless-api /kora endpoint)');
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`paymaster ${method}: ${body.error.message}`);
  return body.result;
}

async function feePayer() {
  if (MODE === 'local') {
    const kp = keyFile('payer');
    if ((await conn.getBalance(kp.publicKey)) < 0.5 * LAMPORTS_PER_SOL) {
      await conn.confirmTransaction(await conn.requestAirdrop(kp.publicKey, 2 * LAMPORTS_PER_SOL), 'confirmed');
    }
    return { pubkey: kp.publicKey, kp };
  }
  const r = await paymasterCall('getPayerSigner', {});
  return { pubkey: new PublicKey(r.signer_address), kp: null };
}

async function buildTx(ixs, payer, signers) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payer.pubkey;
  tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
  if (payer.kp) tx.partialSign(payer.kp);
  for (const s of signers) tx.partialSign(s);
  return tx;
}

async function send(ixs, payer, signers) {
  if (payer.kp) return sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [payer.kp, ...signers], { commitment: 'confirmed' });
  const tx = await buildTx(ixs, payer, signers);
  const wire = tx.serialize({ requireAllSignatures: false }).toString('base64');
  const r = await paymasterCall('signAndSendTransaction', { transaction: wire });
  const sig = r.signature || r;
  await conn.confirmTransaction(sig, 'confirmed');
  return sig;
}

const usd = (raw) => `$${(Number(raw) / 1e6).toFixed(2)}`;

(async () => {
  const client = new LazorKitClient(conn);
  if (!(await conn.getAccountInfo(client.programId))) throw new Error(`LazorKit program ${client.programId.toBase58()} not on ${RPC}`);
  const payer = await feePayer();
  console.log(`mode ${MODE} | rpc ${RPC} | fee payer ${payer.pubkey.toBase58()}`);

  // 1. Demo wallet. Owner key stands in for the user's passkey (Face ID in the app).
  const owner = keyFile('owner');
  const seedFile = path.join(KEY_DIR, `${MODE}-wallet-seed.json`);
  let userSeed;
  if (fs.existsSync(seedFile)) userSeed = Uint8Array.from(JSON.parse(fs.readFileSync(seedFile, 'utf8')));
  else { userSeed = Keypair.generate().publicKey.toBytes(); fs.writeFileSync(seedFile, JSON.stringify(Array.from(userSeed)), { mode: 0o600 }); }
  const w = await client.createWallet({ payer: payer.pubkey, userSeed, owner: { type: 'ed25519', publicKey: owner.publicKey } });
  if (!(await conn.getAccountInfo(w.walletPda))) console.log('createWallet', await send(w.instructions, payer, []));
  console.log('wallet', w.walletPda.toBase58(), '| vault', w.vaultPda.toBase58());

  // 2. USDC: mainnet real, local a test mint with 1.00 in the vault.
  let usdc; let vaultAta;
  if (MODE === 'mainnet') {
    usdc = MAINNET_USDC;
    vaultAta = spl.getAssociatedTokenAddressSync(usdc, w.vaultPda, true);
    const bal = await conn.getTokenAccountBalance(vaultAta).catch(() => null);
    const raw = bal ? BigInt(bal.value.amount) : 0n;
    if (raw < ALLOWANCE.capRaw + ALLOWANCE.perPaymentRaw) {
      console.log(`NOT FUNDED: send at least ${usd(ALLOWANCE.capRaw + ALLOWANCE.perPaymentRaw)} USDC to vault ${w.vaultPda.toBase58()}`);
      process.exit(2);
    }
  } else {
    usdc = await spl.createMint(conn, payer.kp, payer.pubkey, null, 6);
    vaultAta = (await spl.getOrCreateAssociatedTokenAccount(conn, payer.kp, usdc, w.vaultPda, true)).address;
    await spl.mintTo(conn, payer.kp, usdc, vaultAta, payer.kp, 1_000_000n);
  }
  const payee = process.env.PAYEE ? new PublicKey(process.env.PAYEE) : owner.publicKey;
  const payeeAta = spl.getAssociatedTokenAddressSync(usdc, payee, true);
  if (!(await conn.getAccountInfo(payeeAta))) {
    if (MODE === 'mainnet') throw new Error(`payee ${payee.toBase58()} has no USDC account; use an address that already holds USDC`);
    await spl.getOrCreateAssociatedTokenAccount(conn, payer.kp, usdc, payee, true);
  }

  // 3. Grant the allowance.
  const agent = Keypair.generate();
  const expiresAt = BigInt(await conn.getSlot()) + BigInt(ALLOWANCE.minutes) * SLOTS_PER_MINUTE;
  const s = await client.createSession({
    payer: payer.pubkey, walletPda: w.walletPda, adminSigner: ed25519(owner.publicKey),
    sessionKey: agent.publicKey, expiresAt, actions: allowanceActions(usdc),
  });
  console.log(`ALLOWANCE ${usd(ALLOWANCE.capRaw)} total, ${usd(ALLOWANCE.perPaymentRaw)}/payment, ${ALLOWANCE.minutes} min ->`, await send(s.instructions, payer, [owner]));

  async function agentIxs(amount) {
    const ix = spl.createTransferInstruction(vaultAta, payeeAta, w.vaultPda, amount);
    const ex = await client.execute({ payer: payer.pubkey, walletPda: w.walletPda, signer: session(s.sessionPda, agent.publicKey), instructions: [ix] });
    return ex.instructions;
  }

  // 4. Two payments inside the cap land.
  for (let i = 1; i <= 2; i++) console.log(`PAY ${i} ${usd(ALLOWANCE.perPaymentRaw)} OK`, await send(await agentIxs(ALLOWANCE.perPaymentRaw), payer, [agent]));

  // 5. One more cent breaks the cap. Simulate so a program rejection is told apart from a network error.
  // (A different amount from pay 2 also keeps the tx from being deduped as AlreadyProcessed.)
  const tx = await buildTx(await agentIxs(10_000n), payer, [agent]);
  console.log('PAY 3 $0.01 (over cap) ...');
  const sim = await conn.simulateTransaction(tx, undefined, false).catch((e) => ({ value: { err: String(e.message || e), logs: [] } }));
  const logs = (sim.value.logs || []).join(' | ');
  if (sim.value.err && /3026|0xbd2|ActionTokenLimitExceeded/i.test(JSON.stringify(sim.value.err) + logs)) {
    console.log('PASS: over-cap payment REJECTED onchain (ActionTokenLimitExceeded 3026)');
  } else {
    console.log('FAIL: over-cap payment not rejected by the cap:', JSON.stringify(sim.value.err), logs.slice(-400));
    process.exitCode = 1;
  }
  const bal = await conn.getTokenAccountBalance(payeeAta);
  console.log('payee received total', bal.value.uiAmountString);
})().catch((e) => { console.error('allowance error:', e.message || e, e.logs ? e.logs.slice(-6) : ''); process.exit(1); });
