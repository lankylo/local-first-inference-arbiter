import assert from "node:assert/strict";
import test from "node:test";

import { createInferenceArbiter, summarizeReceipts } from "../src/index.js";
import {
  cloudSpy,
  fixedClock,
  idSequence,
  localModelSpy,
  timerCapability,
  timerGrammar
} from "./helpers.mjs";

async function sampleRun() {
  const grammar = timerGrammar();
  const local = localModelSpy(null);
  const cloud = cloudSpy(({ request }) =>
    request.input === "start a timer please"
      ? { capabilityId: "device.timer.set", confidence: 0.9, arguments: { durationSeconds: 60 } }
      : null
  );
  const strategies = [grammar, local.strategy, cloud.strategy];
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies,
    clock: fixedClock,
    idFactory: idSequence()
  });

  const receipts = [];
  for (const request of [
    { input: "set a timer for 1 minute" },
    { input: "start a timer please" },
    { input: "something private", privacy: "local-only" },
    { input: "something else" }
  ]) {
    receipts.push((await arbiter.run(request)).receipt);
  }
  return { receipts, strategies };
}

test("summarises outcomes, resolving tiers and routes from receipts alone", async () => {
  const { receipts } = await sampleRun();
  const summary = summarizeReceipts(receipts);

  assert.equal(summary.receipts, 4);
  assert.deepEqual(summary.outcomes, {
    selected: 2,
    "confirmation-required": 0,
    "policy-blocked": 1,
    unresolved: 1
  });
  assert.deepEqual(summary.resolvedBy, {
    deterministic: 1,
    "conventional-ml": 0,
    "local-small-model": 0,
    "cloud-llm": 1
  });
  assert.deepEqual(summary.resolvedOnDevice, { count: 1, share: 0.25 });
  assert.deepEqual(summary.routes, {
    "timer-grammar": { selected: 1, rejected: 0, abstained: 3, failed: 0, skipped: 0 },
    "local-model": { selected: 0, rejected: 0, abstained: 3, failed: 0, skipped: 0 },
    cloud: { selected: 1, rejected: 0, abstained: 1, failed: 0, skipped: 1 }
  });
  assert.equal(summary.disclosure, null);
});

test("with the strategies, counts requests that reached the cloud and tokens avoided", async () => {
  const { receipts, strategies } = await sampleRun();
  const summary = summarizeReceipts(receipts, { strategies, baselineCloudTokens: 100 });

  // The cloud ran for "start a timer please" and "something else", which it
  // abstained on. The local-only request never left the device.
  assert.deepEqual(summary.disclosure, {
    offDeviceRequests: 2,
    offDeviceShare: 0.5,
    cloudRequests: 2,
    estimatedCloudTokens: 160,
    avoidedCloudTokens: 200
  });
});

test("an on-device strategy that uses the network counts as off-device", async () => {
  const networked = localModelSpy(null, { id: "networked", network: true });
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [timerGrammar(), networked.strategy],
    clock: fixedClock,
    idFactory: idSequence()
  });
  const { receipt } = await arbiter.run({ input: "what is this" });

  const summary = summarizeReceipts([receipt], {
    strategies: [timerGrammar(), networked.strategy]
  });
  assert.equal(summary.disclosure.offDeviceRequests, 1);
  assert.equal(summary.disclosure.cloudRequests, 0);
  assert.equal(summary.disclosure.avoidedCloudTokens, null);
});

test("fails closed on receipts that name an unknown strategy", async () => {
  const { receipts } = await sampleRun();
  assert.throws(
    () => summarizeReceipts(receipts, { strategies: [timerGrammar()] }),
    /local-model, which is not in options.strategies/
  );
});

test("handles an empty list and rejects malformed input", () => {
  const empty = summarizeReceipts([]);
  assert.equal(empty.receipts, 0);
  assert.deepEqual(empty.resolvedOnDevice, { count: 0, share: null });

  assert.throws(() => summarizeReceipts("receipts"), TypeError);
  assert.throws(() => summarizeReceipts([{}]), /Receipt 0/);
  assert.throws(() => summarizeReceipts([], { baselineCloudTokens: 10 }), /needs options.strategies/);
  assert.throws(
    () => summarizeReceipts([], { strategies: [timerGrammar()], baselineCloudTokens: -1 }),
    TypeError
  );
});
