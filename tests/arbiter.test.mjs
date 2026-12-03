import assert from "node:assert/strict";
import test from "node:test";

import {
  CapabilityExecutionError,
  createDelegateStrategy,
  createInferenceArbiter,
  verifyDecisionReceipt
} from "../src/index.js";
import {
  cloudSpy,
  fixedClock,
  idSequence,
  localModelSpy,
  timerCapability,
  timerGrammar
} from "./helpers.mjs";

test("executes a locally satisfiable timer request with zero cloud tokens", async () => {
  const executions = [];
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability(executions)],
    strategies: [timerGrammar()],
    policy: { allowNetwork: false, maxCloudTokens: 0 },
    clock: fixedClock,
    idFactory: idSequence()
  });

  const result = await arbiter.run(
    { input: "set a timer for 10 minutes", modality: "voice", privacy: "local-only" },
    { mode: "execute" }
  );

  assert.equal(result.outcome, "selected");
  assert.equal(result.decision.strategyKind, "deterministic");
  assert.deepEqual(result.decision.arguments, { durationSeconds: 600 });
  assert.deepEqual(result.decision.estimatedCost, {
    cloudTokens: 0,
    energy: "low",
    network: false
  });
  assert.deepEqual(executions, [{ durationSeconds: 600 }]);
  assert.equal(result.receipt.request.inputStored, false);
  assert.equal(JSON.stringify(result.receipt).includes("set a timer for 10 minutes"), false);
  assert.equal(result.receipt.decision.confirmation, "not-required");
  assert.equal(result.confirmationToken, null);
  assert.equal(verifyDecisionReceipt(result.receipt), true);
});

test("uses the least expensive sufficient strategy regardless of input order", async () => {
  const { strategy: cloud, calls } = cloudSpy({
    capabilityId: "device.timer.set",
    confidence: 0.99,
    arguments: { durationSeconds: 600 }
  });
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [cloud, timerGrammar()]
  });

  const result = await arbiter.run({ input: "set a timer for 10 minutes" }, { mode: "execute" });

  assert.equal(result.decision.strategyId, "timer-grammar");
  assert.equal(calls.length, 0);
});

test("decide mode never executes", async () => {
  const executions = [];
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability(executions)],
    strategies: [timerGrammar()]
  });

  const result = await arbiter.run({ input: "set a timer for 3 minutes" });

  assert.equal(result.outcome, "selected");
  assert.equal(result.execution, null);
  assert.deepEqual(executions, []);
});

test("a low-confidence candidate falls through to the next tier", async () => {
  const { strategy: local } = localModelSpy({
    capabilityId: "device.timer.set",
    confidence: 0.5,
    arguments: { durationSeconds: 60 }
  });
  const { strategy: cloud } = cloudSpy({
    capabilityId: "device.timer.set",
    confidence: 0.9,
    arguments: { durationSeconds: 60 }
  });
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [local, cloud]
  });

  const result = await arbiter.run({ input: "a minute please" });

  assert.equal(result.decision.strategyId, "cloud");
  assert.deepEqual(result.trace, [
    { strategyId: "local-model", status: "rejected", reason: "confidence-below-threshold" },
    { strategyId: "cloud", status: "selected" }
  ]);
});

test("rejects an unknown capability and continues", async () => {
  const { strategy: local } = localModelSpy({ capabilityId: "no.such.thing", confidence: 1 });
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [local]
  });

  const result = await arbiter.run({ input: "do the thing" });

  assert.equal(result.outcome, "unresolved");
  assert.deepEqual(result.trace, [
    { strategyId: "local-model", status: "rejected", reason: "unknown-capability" }
  ]);
});

for (const confidence of [Number.NaN, Infinity, -0.1, 1.5, "1", undefined]) {
  test(`rejects confidence ${String(confidence)} instead of selecting or crashing`, async () => {
    const executions = [];
    const { strategy: local } = localModelSpy({
      capabilityId: "device.timer.set",
      confidence,
      arguments: { durationSeconds: 60 }
    });
    const arbiter = createInferenceArbiter({
      capabilities: [timerCapability(executions)],
      strategies: [local]
    });

    const result = await arbiter.run({ input: "a minute" }, { mode: "execute" });

    assert.equal(result.outcome, "unresolved");
    assert.equal(result.trace[0].reason, "invalid-confidence");
    assert.deepEqual(executions, []);
  });
}

for (const [label, arguments_] of [
  ["undefined value", { durationSeconds: undefined }],
  ["NaN value", { durationSeconds: Number.NaN }],
  ["Date instance", { at: new Date(0) }],
  ["array", [1, 2]],
  ["string", "600"]
]) {
  test(`rejects non-JSON arguments (${label}) before anything executes`, async () => {
    const executions = [];
    const { strategy: local } = localModelSpy({
      capabilityId: "device.timer.set",
      confidence: 1,
      arguments: arguments_
    });
    const arbiter = createInferenceArbiter({
      capabilities: [timerCapability(executions)],
      strategies: [local]
    });

    const result = await arbiter.run({ input: "a minute" }, { mode: "execute" });

    assert.equal(result.outcome, "unresolved");
    assert.deepEqual(result.trace, [
      { strategyId: "local-model", status: "rejected", reason: "invalid-arguments" }
    ]);
    assert.deepEqual(executions, []);
  });
}

test("validateArguments must return exactly true", async () => {
  const executions = [];
  const results = [];
  for (const validateArguments of [
    () => false,
    () => undefined,
    () => 1,
    () => {
      throw new Error("bad");
    },
    (args) => Number.isInteger(args.durationSeconds) && args.durationSeconds > 0
  ]) {
    const { strategy: cloud } = cloudSpy({
      capabilityId: "device.timer.set",
      confidence: 0.95,
      arguments: { durationSeconds: 30 }
    });
    const arbiter = createInferenceArbiter({
      capabilities: [{ ...timerCapability(executions), validateArguments }],
      strategies: [cloud]
    });
    results.push((await arbiter.run({ input: "x" }, { mode: "execute" })).outcome);
  }

  assert.deepEqual(results, ["unresolved", "unresolved", "unresolved", "unresolved", "selected"]);
  assert.equal(executions.length, 1);
});

test("the capability receives frozen arguments identical to the receipt digest input", async () => {
  let received;
  const arbiter = createInferenceArbiter({
    capabilities: [
      {
        ...timerCapability(),
        execute(arguments_) {
          received = arguments_;
          assert.throws(() => {
            arguments_.durationSeconds = 1;
          }, TypeError);
          return null;
        }
      }
    ],
    strategies: [timerGrammar()]
  });

  const result = await arbiter.run({ input: "set a timer for 2 minutes" }, { mode: "execute" });

  assert.equal(Object.isFrozen(received), true);
  assert.equal(received.durationSeconds, 120);
  assert.equal(result.decision.arguments, received);
});

test("a failing capability throws CapabilityExecutionError carrying the receipt", async () => {
  const arbiter = createInferenceArbiter({
    capabilities: [
      {
        ...timerCapability(),
        execute() {
          throw new Error("clock unavailable");
        }
      }
    ],
    strategies: [timerGrammar()]
  });

  await assert.rejects(
    arbiter.run({ input: "set a timer for 2 minutes" }, { mode: "execute" }),
    (error) => {
      assert.ok(error instanceof CapabilityExecutionError);
      assert.equal(error.cause.message, "clock unavailable");
      assert.equal(error.receipt.outcome, "selected");
      assert.equal(verifyDecisionReceipt(error.receipt), true);
      return true;
    }
  );
});

test("a throwing strategy is recorded as failed, reported to the hook, and kept out of receipts", async () => {
  const reported = [];
  const failing = createDelegateStrategy(
    { id: "local-model", kind: "local-small-model", execution: "on-device" },
    async ({ request }) => {
      throw new Error(`could not parse ${request.input}`);
    }
  );
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [failing],
    onStrategyError: (error, info) => {
      reported.push([error.message, info]);
      throw new Error("a broken hook must not change routing");
    }
  });

  const result = await arbiter.run({ input: "secret words" });

  assert.equal(result.outcome, "unresolved");
  assert.deepEqual(result.trace, [
    { strategyId: "local-model", status: "failed", reason: "strategy-failed" }
  ]);
  assert.deepEqual(reported, [
    ["could not parse secret words", { strategyId: "local-model", kind: "local-small-model" }]
  ]);
  assert.equal(JSON.stringify(result.receipt).includes("secret words"), false);
});

test("a hung strategy times out, is aborted, and the next tier runs", async () => {
  let aborted = false;
  const hung = createDelegateStrategy(
    { id: "local-model", kind: "local-small-model", execution: "on-device", timeoutMs: 20 },
    ({ signal }) =>
      new Promise(() => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
      })
  );
  const { strategy: cloud } = cloudSpy({
    capabilityId: "device.timer.set",
    confidence: 0.9,
    arguments: { durationSeconds: 60 }
  });
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability()],
    strategies: [hung, cloud],
    strategyTimeoutMs: 10_000
  });

  const result = await arbiter.run({ input: "a minute" });

  assert.equal(aborted, true);
  assert.equal(result.decision.strategyId, "cloud");
  assert.deepEqual(result.trace[0], {
    strategyId: "local-model",
    status: "failed",
    reason: "strategy-timeout"
  });
});

test("strategies receive capability metadata without functions", async () => {
  const { strategy: local, calls } = localModelSpy(null);
  const arbiter = createInferenceArbiter({
    capabilities: [{ ...timerCapability(), validateArguments: () => true }],
    strategies: [local]
  });

  await arbiter.run({ input: "anything" });

  const [capability] = calls[0].capabilities;
  assert.equal(capability.id, "device.timer.set");
  assert.equal("execute" in capability, false);
  assert.equal("validateArguments" in capability, false);
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test("a regex rule without extract omits optional groups that did not match", async () => {
  const { createRegexStrategy } = await import("../src/index.js");
  const executions = [];
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability(executions)],
    strategies: [
      createRegexStrategy({
        id: "grammar",
        rules: [
          {
            capabilityId: "device.timer.set",
            pattern: /^timer (?<minutes>\d+)(?: label (?<label>\w+))?$/
          }
        ]
      })
    ]
  });

  const result = await arbiter.run({ input: "timer 5" }, { mode: "execute" });

  assert.equal(result.outcome, "selected");
  assert.deepEqual(executions, [{ minutes: "5" }]);
});
