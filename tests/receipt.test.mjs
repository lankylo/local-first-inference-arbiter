import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";

import {
  canonicalize,
  createInferenceArbiter,
  verifyDecisionReceipt,
  verifyReceiptChain
} from "../src/index.js";
import { fixedClock, idSequence, timerCapability, timerGrammar } from "./helpers.mjs";

const digestKey = "0123456789abcdef0123456789abcdef";

function arbiter(options = {}) {
  return createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [timerGrammar()],
    clock: fixedClock,
    idFactory: idSequence(),
    ...options
  });
}

test("detects receipt tampering and validates a receipt chain", async () => {
  const instance = arbiter();
  const first = await instance.run({ input: "set a timer for 1 minute" });
  const second = await instance.run(
    { input: "set a timer for 2 minutes" },
    { previousReceiptDigest: first.receipt.receiptDigest }
  );

  assert.equal(verifyReceiptChain([first.receipt, second.receipt]), true);

  const tampered = structuredClone(second.receipt);
  tampered.decision.confidence = 0.1;
  assert.equal(verifyDecisionReceipt(tampered), false);
  assert.equal(verifyReceiptChain([first.receipt, tampered]), false);
});

test("verifies a chain segment that does not start at the beginning", async () => {
  const instance = arbiter();
  const receipts = [];
  let previousReceiptDigest = null;
  for (const minutes of [1, 2, 3]) {
    const { receipt } = await instance.run(
      { input: `set a timer for ${minutes} minutes` },
      { previousReceiptDigest }
    );
    receipts.push(receipt);
    previousReceiptDigest = receipt.receiptDigest;
  }

  const segment = receipts.slice(1);
  assert.equal(verifyReceiptChain(segment), false);
  assert.equal(
    verifyReceiptChain(segment, { previousReceiptDigest: receipts[0].receiptDigest }),
    true
  );
  assert.equal(
    verifyReceiptChain([receipts[0], receipts[2]], { previousReceiptDigest: null }),
    false
  );
});

test("receipts are deeply frozen", async () => {
  const { receipt } = await arbiter().run({ input: "set a timer for 1 minute" });

  assert.equal(Object.isFrozen(receipt.request), true);
  assert.equal(Object.isFrozen(receipt.decision), true);
  assert.equal(Object.isFrozen(receipt.routeTrace[0]), true);
});

test("unkeyed digests are plain SHA-256 and guessable for short inputs", async () => {
  const { receipt } = await arbiter().run({ input: "set a timer for 1 minute" });
  const guess = createHash("sha256").update("set a timer for 1 minute").digest("hex");

  assert.equal(receipt.schemaVersion, "1.3");
  assert.equal(receipt.request.inputDigest, `sha256:${guess}`);
});

test("a digest key switches input and argument digests to HMAC", async () => {
  const { receipt } = await arbiter({ digestKey }).run({ input: "set a timer for 1 minute" });
  const hmac = (value) => createHmac("sha256", digestKey).update(value).digest("hex");
  const guess = createHash("sha256").update("set a timer for 1 minute").digest("hex");

  assert.equal(receipt.request.inputDigest, `hmac-sha256:${hmac("set a timer for 1 minute")}`);
  assert.notEqual(receipt.request.inputDigest, `sha256:${guess}`);
  assert.equal(
    receipt.decision.argumentsDigest,
    `hmac-sha256:${hmac(canonicalize({ durationSeconds: 60 }))}`
  );
  assert.equal(verifyDecisionReceipt(receipt), true);
});

test("rejects short or malformed digest keys", () => {
  for (const key of ["short", new Uint8Array(16), 12345, {}]) {
    assert.throws(() => arbiter({ digestKey: key }), /digestKey/);
  }
  assert.doesNotThrow(() => arbiter({ digestKey: new Uint8Array(32) }));
});

test("verifyDecisionReceipt returns false for receipts that cannot be canonicalised", () => {
  assert.equal(verifyDecisionReceipt({ receiptDigest: "sha256:x", bad: undefined }), false);
  assert.equal(verifyDecisionReceipt(null), false);
});
