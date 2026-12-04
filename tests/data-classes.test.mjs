import assert from "node:assert/strict";
import test from "node:test";

import { createInferenceArbiter, verifyDecisionReceipt } from "../src/index.js";
import { cloudSpy, localModelSpy, timerCapability, timerGrammar } from "./helpers.mjs";

const timerCandidate = {
  capabilityId: "device.timer.set",
  confidence: 0.99,
  arguments: { durationSeconds: 60 }
};

// A networked on-device route, an offline on-device route, and a cloud route.
function routes() {
  const networked = localModelSpy(null, { id: "networked", network: true });
  const offline = localModelSpy(null, { id: "offline", network: false });
  const cloud = cloudSpy(timerCandidate);
  return {
    networked,
    offline,
    cloud,
    strategies: [networked.strategy, offline.strategy, cloud.strategy]
  };
}

function traceOf(result) {
  return result.trace.map(({ strategyId, status, reason }) => [strategyId, status, reason]);
}

test("a detected data class blocks cloud and networked routes", async () => {
  const { networked, offline, cloud, strategies } = routes();
  const seen = [];
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies,
    classifyData: ({ request, signal }) => {
      seen.push({ input: request.input, aborted: signal.aborted });
      return /heart rate/.test(request.input) ? ["health"] : [];
    }
  });

  const result = await arbiter.run({ input: "time my heart rate for a minute" });

  assert.deepEqual(seen, [{ input: "time my heart rate for a minute", aborted: false }]);
  assert.equal(networked.calls.length, 0);
  assert.equal(offline.calls.length, 1);
  assert.equal(cloud.calls.length, 0);
  assert.deepEqual(traceOf(result), [
    ["networked", "skipped", "data-class-blocked-from-cloud"],
    ["offline", "abstained", undefined],
    ["cloud", "skipped", "data-class-blocked-from-cloud"]
  ]);

  // Strategies see the detected class too.
  assert.deepEqual(offline.calls[0].request.dataClasses, ["health"]);

  assert.deepEqual(
    {
      dataClasses: result.receipt.request.dataClasses,
      detectedDataClasses: result.receipt.request.detectedDataClasses,
      dataClassification: result.receipt.request.dataClassification
    },
    { dataClasses: ["health"], detectedDataClasses: ["health"], dataClassification: "completed" }
  );
  assert.equal(result.receipt.schemaVersion, "1.3");
  assert.equal(verifyDecisionReceipt(result.receipt), true);
});

test("the classifier adds classes but can never remove declared ones", async () => {
  const { cloud, strategies } = routes();
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies,
    classifyData: () => ["location", "location"]
  });

  const result = await arbiter.run({
    input: "set a timer",
    dataClasses: ["health", "health"]
  });

  assert.equal(cloud.calls.length, 0);
  assert.equal(result.trace.at(-1).reason, "data-class-blocked-from-cloud");
  assert.deepEqual(result.receipt.request.dataClasses, ["health", "location"]);
  assert.deepEqual(result.receipt.request.detectedDataClasses, ["location"]);
});

test("routes still run when the classifier finds nothing sensitive", async () => {
  const { cloud, strategies } = routes();
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies,
    classifyData: async () => []
  });

  const result = await arbiter.run({ input: "set a timer for a minute" });

  assert.equal(result.outcome, "selected");
  assert.equal(cloud.calls.length, 1);
  assert.deepEqual(result.receipt.request.dataClasses, []);
  assert.equal(result.receipt.request.dataClassification, "completed");
});

for (const [name, classifyData] of [
  ["throws", () => {
    throw new Error("detector crashed on private text");
  }],
  ["returns undefined", () => undefined],
  ["returns a string", () => "health"],
  ["returns non-strings", () => [1]]
]) {
  test(`a classifier that ${name} fails closed`, async () => {
    const { networked, offline, cloud, strategies } = routes();
    const errors = [];
    const arbiter = createInferenceArbiter({
      capabilities: [timerCapability()],
      strategies,
      classifyData,
      onStrategyError: (error, info) => errors.push(info)
    });

    const result = await arbiter.run({ input: "set a timer for a minute" });

    assert.equal(networked.calls.length, 0);
    assert.equal(offline.calls.length, 1);
    assert.equal(cloud.calls.length, 0);
    assert.equal(result.outcome, "policy-blocked");
    assert.deepEqual(traceOf(result), [
      ["networked", "skipped", "data-classification-failed"],
      ["offline", "abstained", undefined],
      ["cloud", "skipped", "data-classification-failed"]
    ]);
    assert.equal(result.receipt.request.dataClassification, "failed");
    assert.deepEqual(errors, [{ strategyId: "classifyData", kind: "data-classifier" }]);
  });
}

test("a classifier that hangs is aborted by strategyTimeoutMs and fails closed", async () => {
  const { cloud, strategies } = routes();
  let signal;
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies,
    strategyTimeoutMs: 5,
    classifyData: (input) => {
      signal = input.signal;
      return new Promise(() => {});
    }
  });

  const result = await arbiter.run({ input: "set a timer for a minute" });

  assert.equal(signal.aborted, true);
  assert.equal(cloud.calls.length, 0);
  assert.equal(result.receipt.request.dataClassification, "failed");
});

test("other policy reasons take precedence over a failed classification", async () => {
  const { strategies } = routes();
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies,
    classifyData: () => {
      throw new Error("x");
    }
  });

  const result = await arbiter.run({ input: "x", privacy: "local-only" });
  assert.equal(result.trace.at(-1).reason, "local-only-request");
});

test("without a classifier, receipts record the declared classes", async () => {
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [timerGrammar()]
  });

  const result = await arbiter.run({
    input: "set a timer for 1 minute",
    dataClasses: ["location", "health"]
  });

  assert.deepEqual(result.receipt.request, {
    inputDigest: result.receipt.request.inputDigest,
    inputStored: false,
    modality: "text",
    privacy: "standard",
    dataClasses: ["health", "location"],
    detectedDataClasses: [],
    dataClassification: "not-configured"
  });
});

test("classifyData must be a function", () => {
  assert.throws(
    () =>
      createInferenceArbiter({
        capabilities: [timerCapability()],
        strategies: [timerGrammar()],
        classifyData: ["health"]
      }),
    /classifyData must be a function/
  );
});
