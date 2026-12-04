import assert from "node:assert/strict";
import test from "node:test";

import {
  createDecisionReceipt,
  createInferenceArbiter,
  verifyReceiptChain
} from "../src/index.js";
import { fixedClock, idSequence, timerCapability, timerGrammar } from "./helpers.mjs";

function chainedArbiter(receiptChain = true) {
  return createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [timerGrammar()],
    clock: fixedClock,
    idFactory: idSequence(),
    receiptChain
  });
}

async function issue(arbiter, count) {
  const receipts = [];
  for (let minutes = 1; minutes <= count; minutes += 1) {
    receipts.push((await arbiter.run({ input: `set a timer for ${minutes} minutes` })).receipt);
  }
  return receipts;
}

test("with receiptChain the arbiter numbers and links receipts itself", async () => {
  const arbiter = chainedArbiter();
  assert.equal(arbiter.receiptChainHead, null);

  const receipts = await issue(arbiter, 3);

  assert.deepEqual(
    receipts.map((receipt) => receipt.sequence),
    [1, 2, 3]
  );
  assert.equal(receipts[0].previousReceiptDigest, null);
  assert.equal(receipts[1].previousReceiptDigest, receipts[0].receiptDigest);
  assert.deepEqual(arbiter.receiptChainHead, {
    sequence: 3,
    receiptDigest: receipts[2].receiptDigest
  });
  assert.equal(Object.isFrozen(arbiter.receiptChainHead), true);
  assert.equal(verifyReceiptChain(receipts), true);
});

test("concurrent runs still get consecutive numbers", async () => {
  const arbiter = chainedArbiter();
  const results = await Promise.all(
    [1, 2, 3, 4].map((minutes) => arbiter.run({ input: `set a timer for ${minutes} minutes` }))
  );
  const receipts = results.map((result) => result.receipt).sort((a, b) => a.sequence - b.sequence);

  assert.deepEqual(
    receipts.map((receipt) => receipt.sequence),
    [1, 2, 3, 4]
  );
  assert.equal(verifyReceiptChain(receipts), true);
});

test("a head kept apart from the log detects receipts deleted from the end", async () => {
  const arbiter = chainedArbiter();
  const receipts = await issue(arbiter, 4);
  const head = arbiter.receiptChainHead;

  // Without the head, a truncated chain still looks valid.
  assert.equal(verifyReceiptChain(receipts.slice(0, 3)), true);
  assert.equal(verifyReceiptChain(receipts.slice(0, 3), { head }), false);
  assert.equal(verifyReceiptChain(receipts, { head }), true);
  assert.equal(verifyReceiptChain([], { head }), false);
  assert.equal(
    verifyReceiptChain(receipts, { head: { ...head, sequence: 5 } }),
    false
  );
});

test("gaps and reordering are rejected", async () => {
  const receipts = await issue(chainedArbiter(), 3);

  assert.equal(verifyReceiptChain([receipts[0], receipts[2]]), false);
  assert.equal(verifyReceiptChain([receipts[1], receipts[0], receipts[2]]), false);
  // A chain checked from its beginning must start at 1.
  assert.equal(verifyReceiptChain(receipts.slice(1)), false);
});

test("a segment verifies against the receipt before it", async () => {
  const receipts = await issue(chainedArbiter(), 4);
  const segment = receipts.slice(2);
  const before = receipts[1];

  assert.equal(
    verifyReceiptChain(segment, {
      previousReceiptDigest: before.receiptDigest,
      previousSequence: before.sequence
    }),
    true
  );
  assert.equal(
    verifyReceiptChain(segment, { previousReceiptDigest: before.receiptDigest }),
    true
  );
  assert.equal(
    verifyReceiptChain(segment, {
      previousReceiptDigest: before.receiptDigest,
      previousSequence: 7
    }),
    false
  );
});

test("an arbiter resumes the chain from a stored head", async () => {
  const first = chainedArbiter();
  const earlier = await issue(first, 2);

  // After a restart, resume from the last stored receipt.
  const resumed = chainedArbiter({ head: earlier.at(-1) });
  const later = await issue(resumed, 2);

  assert.deepEqual(
    later.map((receipt) => receipt.sequence),
    [3, 4]
  );
  assert.equal(later[0].previousReceiptDigest, earlier[1].receiptDigest);
  assert.equal(verifyReceiptChain([...earlier, ...later]), true);
  assert.equal(verifyReceiptChain([...earlier, ...later], { head: resumed.receiptChainHead }), true);

  // A { sequence, receiptDigest } pair saved from receiptChainHead also works.
  const fromPair = chainedArbiter({ head: { ...first.receiptChainHead } });
  assert.equal((await issue(fromPair, 1))[0].sequence, 3);

  // An empty head starts a new chain.
  assert.equal((await issue(chainedArbiter({ head: null }), 1))[0].sequence, 1);
});

test("receiptChain rejects bad heads and manual linking", async () => {
  for (const head of [
    { sequence: 0, receiptDigest: "sha256:x" },
    { sequence: 1.5, receiptDigest: "sha256:x" },
    { sequence: 2, receiptDigest: "hmac-sha256:x" },
    "sha256:x"
  ]) {
    assert.throws(() => chainedArbiter({ head }), /receiptChain\.head/);
  }

  await assert.rejects(
    chainedArbiter().run({ input: "x" }, { previousReceiptDigest: null }),
    /cannot be used with receiptChain/
  );
});

test("without receiptChain, receipts have no sequence and manual linking still works", async () => {
  const arbiter = chainedArbiter(false);
  const first = (await arbiter.run({ input: "set a timer for 1 minute" })).receipt;
  const second = (
    await arbiter.run(
      { input: "set a timer for 2 minutes" },
      { previousReceiptDigest: first.receiptDigest }
    )
  ).receipt;

  assert.equal(first.sequence, null);
  assert.equal(arbiter.receiptChainHead, null);
  assert.equal(verifyReceiptChain([first, second]), true);
  assert.equal(verifyReceiptChain([first, second], { previousSequence: 0 }), false);
});

test("numbered and unnumbered receipts cannot be mixed in one chain", async () => {
  const [numbered] = await issue(chainedArbiter(), 1);
  const unnumbered = createDecisionReceipt({
    request: { input: "x" },
    outcome: "unresolved",
    decision: null,
    trace: [],
    previousReceiptDigest: numbered.receiptDigest
  });

  assert.equal(verifyReceiptChain([numbered, unnumbered]), false);
  assert.throws(
    () =>
      createDecisionReceipt({
        request: { input: "x" },
        outcome: "unresolved",
        decision: null,
        trace: [],
        sequence: 0
      }),
    /sequence/
  );
});
