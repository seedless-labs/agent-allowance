# agent allowance demo

An AI agent gets a small USDC allowance from a seedless wallet. The cap and the
expiry live in a LazorKit session and are enforced by the LazorKit program on
chain. The agent can't spend past them, even if its key leaks.

Rules (the same `JUDGE_ALLOWANCE` the seedless app grants):
$0.10 total, $0.05 a payment, 15 minutes, Token program only, zero SOL, SEED and USDT locked at zero.

`allowance.cjs` grants the allowance, makes two $0.05 payments, then tries $0.01
more. That last one must fail with `ActionTokenLimitExceeded` (3026).

## local, free

Runs the real mainnet LazorKit program on a local validator.

    solana-test-validator --reset --ledger /tmp/lazor-ledger \
      --url https://api.mainnet-beta.solana.com \
      --clone-upgradeable-program LazorjRFNavitUaBu5m3WaNPjU1maipvSW2rZfAFAKi
    node allowance.cjs

## mainnet

Fees are paid by the seedless paymaster (gas pool 8aGB…). Payments go to `PAYEE`,
which is our own address, so the money comes back to us.

    MODE=mainnet RPC_URL=<mainnet rpc> PAYMASTER_URL=<seedless-api>/kora \
      PAYEE=<our address that already holds usdc> node allowance.cjs

The first run prints the vault address and exits with `NOT FUNDED`. Send it $0.15
or more of USDC, then run it again.

## agent pays an x402 link

`x402-pay.cjs` uses the same wallet. It gets the 402 from a seedless paid link,
grants a fresh allowance, and has the agent pay the price from it. Seedless co-signs
as fee payer and sends only if the seller's deposit gains exactly the price. The
usdc goes to the seller's payout order, and the naira lands in their bank. The link
must be priced at $0.05 or less, or the chain blocks it.

    LINK=<paid link url> RPC_URL=<mainnet rpc> PAYMASTER_URL=<seedless-api>/kora \
      node x402-pay.cjs

Needs seedless-api with allowance payments (seedless-api PR #65).

## keys

Keys are kept in `~/.seedless-agent-demo/` (override with `KEY_DIR` or `OWNER_KEYPAIR`),
never in the repo. In this script an ed25519 owner key stands in for the passkey.
In the app, the user grants the allowance with Face ID.

## judge page (try it without a phone)

`judge/index.html` is a one-button page. `api/judge.js` (Vercel Node function)
runs the whole demo on mainnet and streams four steps back: the agent reads
the 402, a demo wallet grants it $0.10 / $0.05 a payment / 15 min, the agent
pays the link and the naira payout order starts, then it signs $0.06 and the
LazorKit program refuses it (simulated, so the refusal costs nothing).

The judge spends nothing. The demo wallet pays our own link, so the USDC comes
back as naira. Gas comes from the seedless pool.

Deploy from this folder (`vercel --cwd agent-demo`). Env, never in the repo:

| name | what |
|---|---|
| `RPC_URL` | mainnet RPC |
| `PAYMASTER_URL` | seedless-api `/kora` |
| `JUDGE_LINK` | a seedless paid link priced at or under $0.05 |
| `JUDGE_OWNER_SECRET` | demo owner key, bs58 (64 bytes) |
| `JUDGE_WALLET_SEED` | demo wallet seed, base64 |
| `JUDGE_OFF` | `1` pauses the page |

Abuse limits: the session caps every run at $0.10 onchain, the demo vault
holds a few dollars, and a Vercel Firewall rate-limit rule on `/api/judge`
(3 per IP per hour) stops loops. Needs seedless-api with the
`lazorkit-session` 402 entry deployed.
