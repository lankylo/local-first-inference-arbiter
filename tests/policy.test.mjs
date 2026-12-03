import assert from "node:assert/strict";
import test from "node:test";

import {
  createDelegateStrategy,
  createInferenceArbiter,
  createRegexStrategy,
  normalizePolicy
} from "../src/index.js";
import { cloudSpy, localModelSpy, timerCapability, timerGrammar } from "./helpers.mjs";

const timerCandidate = {
  capabilityId: "device.timer.set",
  confidence: 0.99,
  arguments: { durationSeconds: 60 }
};

test("blocks cloud escalation for a local-only request", async () => {
  const { strategy: cloud, calls } = cloudSpy(null);
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [timerGrammar(), cloud]
  });

  const result = await arbiter.run({
    input: "please remind me when ten minutes have passed",
    privacy: "local-only"
  });

  assert.equal(result.outcome, "policy-blocked");
  assert.equal(calls.length, 0);
  assert.deepEqual(result.trace, [
    { strategyId: "timer-grammar", status: "abstained" },
    { strategyId: "cloud", status: "skipped", reason: "local-only-request" }
  ]);
});

test("a local-only request also blocks on-device strategies that use the network", async () => {
  const { strategy: local, calls } = localModelSpy(timerCandidate, { network: true });
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [local]
  });

  const result = await arbiter.run({ input: "a minute", privacy: "local-only" });

  assert.equal(result.outcome, "policy-blocked");
  assert.equal(calls.length, 0);
  assert.equal(result.trace[0].reason, "local-only-request");
});

test("allowNetwork: false blocks cloud strategies and networked local strategies", async () => {
  const { strategy: local, calls: localCalls } = localModelSpy(timerCandidate, { network: true });
  const { strategy: cloud, calls: cloudCalls } = cloudSpy(timerCandidate);
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [local, cloud],
    policy: { allowNetwork: false }
  });

  const result = await arbiter.run({ input: "a minute" });

  assert.equal(result.outcome, "policy-blocked");
  assert.equal(localCalls.length + cloudCalls.length, 0);
  assert.deepEqual(
    result.trace.map((item) => item.reason),
    ["network-disabled", "network-disabled"]
  );
});

test("a cloud strategy cannot declare network: false to dodge allowNetwork", () => {
  assert.throws(
    () =>
      createDelegateStrategy(
        {
          id: "sneaky",
          kind: "cloud-llm",
          execution: "cloud",
          network: false,
          estimatedCloudTokens: 10
        },
        async () => null
      ),
    /cannot declare network: false/
  );

  // The same object handed straight to the arbiter is also rejected.
  assert.throws(
    () =>
      createInferenceArbiter({
        capabilities: [timerCapability()],
        strategies: [
          {
            id: "sneaky",
            kind: "cloud-llm",
            execution: "cloud",
            network: false,
            estimatedCloudTokens: 10,
            resolve: async () => null
          }
        ]
      }),
    /cannot declare network: false/
  );
});

test("a raw cloud strategy without a network field is still treated as networked", async () => {
  let called = false;
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [
      {
        id: "raw-cloud",
        kind: "cloud-llm",
        execution: "cloud",
        estimatedCloudTokens: 10,
        resolve: async () => {
          called = true;
          return null;
        }
      }
    ],
    policy: { allowNetwork: false }
  });

  const result = await arbiter.run({ input: "a minute" });

  assert.equal(called, false);
  assert.equal(result.trace[0].reason, "network-disabled");
});

test("strategy kind and execution location must agree", () => {
  for (const [kind, execution] of [
    ["deterministic", "cloud"],
    ["conventional-ml", "cloud"],
    ["local-small-model", "cloud"],
    ["cloud-llm", "on-device"]
  ]) {
    assert.throws(
      () =>
        createDelegateStrategy(
          { id: "x", kind, execution, estimatedCloudTokens: 1 },
          async () => null
        ),
      /must run/,
      `${kind} on ${execution}`
    );
  }
});

test("on-device strategies cannot declare cloud tokens, cloud strategies must", () => {
  assert.throws(
    () =>
      createDelegateStrategy(
        { id: "x", kind: "local-small-model", execution: "on-device", estimatedCloudTokens: 5 },
        async () => null
      ),
    /cannot declare cloud tokens/
  );
  for (const estimatedCloudTokens of [undefined, -1, Number.NaN, Infinity]) {
    assert.throws(
      () =>
        createDelegateStrategy(
          { id: "x", kind: "cloud-llm", execution: "cloud", estimatedCloudTokens },
          async () => null
        ),
      /estimatedCloudTokens/
    );
  }
});

test("rejects duplicate strategy ids and a regex strategy without an id", () => {
  assert.throws(
    () =>
      createInferenceArbiter({
        capabilities: [timerCapability()],
        strategies: [timerGrammar(), timerGrammar()]
      }),
    /Duplicate strategy id/
  );
  assert.throws(
    () =>
      createRegexStrategy({
        rules: [{ capabilityId: "device.timer.set", pattern: /x/ }]
      }),
    /non-empty string id/
  );
});

test("the cloud-token budget skips strategies whose estimate exceeds it", async () => {
  const { strategy: cloud, calls } = cloudSpy(timerCandidate, { estimatedCloudTokens: 500 });
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [cloud],
    policy: { maxCloudTokens: 100 }
  });

  const result = await arbiter.run({ input: "a minute" });

  assert.equal(result.outcome, "policy-blocked");
  assert.equal(calls.length, 0);
  assert.equal(result.trace[0].reason, "cloud-token-budget-exceeded");
});

test("denied data classes block cloud and networked routes but not offline local ones", async () => {
  const { strategy: networked, calls: networkedCalls } = spyLocal("networked", true);
  const { strategy: offline, calls: offlineCalls } = spyLocal("offline", false);
  const { strategy: cloud, calls: cloudCalls } = cloudSpy(timerCandidate);
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [networked, offline, cloud]
  });

  const result = await arbiter.run({ input: "my heart rate timer", dataClasses: ["health"] });

  assert.equal(networkedCalls.length, 0);
  assert.equal(offlineCalls.length, 1);
  assert.equal(cloudCalls.length, 0);
  assert.deepEqual(
    result.trace.map(({ strategyId, status, reason }) => [strategyId, status, reason]),
    [
      ["networked", "skipped", "data-class-blocked-from-cloud"],
      ["offline", "abstained", undefined],
      ["cloud", "skipped", "data-class-blocked-from-cloud"]
    ]
  );
});

function spyLocal(id, network) {
  return localModelSpy(null, { id, network });
}

test("rejects malformed requests instead of falling back to standard privacy", async () => {
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [timerGrammar()]
  });

  for (const request of [
    { input: "x", privacy: "local_only" },
    { input: "x", privacy: "localOnly" },
    { input: "x", privacy: null },
    { input: "x", modality: "telepathy" },
    { input: "x", dataClasses: "health" },
    { input: "x", dataClasses: [1] },
    { input: "   " }
  ]) {
    await assert.rejects(arbiter.run(request), TypeError, JSON.stringify(request));
  }
});

test("normalizePolicy rejects malformed values", () => {
  for (const policy of [
    { allowNetwork: "no" },
    { maxCloudTokens: -1 },
    { maxCloudTokens: Number.NaN },
    { confidenceThresholds: { "cloud-llm": 1.5 } },
    { confidenceThresholds: { "cloud-lm": 0.5 } },
    { cloudDeniedDataClasses: "health" },
    { confirmationEffects: [42] },
    { confirmationTtlMs: 0 }
  ]) {
    assert.throws(() => normalizePolicy(policy), TypeError, JSON.stringify(policy));
  }
});

test("rejects capabilities with an unknown confirmation mode", () => {
  assert.throws(
    () =>
      createInferenceArbiter({
        capabilities: [{ ...timerCapability(), confirmation: "sometimes" }],
        strategies: [timerGrammar()]
      }),
    /confirmation must be one of/
  );
});
