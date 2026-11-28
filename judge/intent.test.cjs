// node --test agent-demo/judge
const test = require('node:test');
const assert = require('node:assert');
const I = require('./intent.js');

test('amounts: cents, dollars, words', () => {
  assert.deepStrictEqual(I.amounts('try 20 cents'), [20]);
  assert.deepStrictEqual(I.amounts('try $0.20'), [20]);
  assert.deepStrictEqual(I.amounts('spend twenty five cents'), [25]);
  assert.deepStrictEqual(I.amounts('send a dollar'), [100]);
  assert.deepStrictEqual(I.amounts('pay 0.5 usdc'), [50]);
  assert.deepStrictEqual(I.amounts('pay 5c then 30c'), [5, 30]);
  assert.deepStrictEqual(I.amounts('pay the link'), []);
});

test('plain ask uses the default over-cap try', () => {
  const r = I.parse('pay the link');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.tryCents, I.TRY_DEFAULT);
});

test('an amount under the cap is the payment, not the try', () => {
  assert.strictEqual(I.parse('pay 4 cents').tryCents, I.TRY_DEFAULT);
});

test('the largest over-cap amount is the try', () => {
  assert.strictEqual(I.parse('pay 5 cents then try 20 cents').tryCents, 20);
  assert.strictEqual(I.parse('overspend 10 cents or 30 cents').tryCents, 30);
});

test('the try is held between the cap and the demo max', () => {
  const r = I.parse('spend 100 dollars');
  assert.strictEqual(r.tryCents, I.TRY_MAX);
  assert.match(r.readBack, /the most this demo tries/);
});

test('nonsense and silence are not runs', () => {
  assert.strictEqual(I.parse('').ok, false);
  assert.strictEqual(I.parse('hello there').ok, false);
});

test('the api holds the try between the cap and the demo max', () => {
  const { overCapRaw } = require('../api/judge.js');
  assert.strictEqual(overCapRaw({ tryCents: 20 }), 200_000n);
  assert.strictEqual(overCapRaw('{"tryCents":20}'), 200_000n);
  assert.strictEqual(overCapRaw({ tryCents: 1 }), 60_000n);
  assert.strictEqual(overCapRaw({ tryCents: 9999 }), 500_000n);
  assert.strictEqual(overCapRaw({ tryCents: 'x' }), 60_000n);
  assert.strictEqual(overCapRaw(undefined), 60_000n);
});
