import assert from "node:assert/strict";
import test from "node:test";

import {
  createDelegateStrategy,
  createInferenceArbiter,
  createRegexStrategy,
  verifyDecisionReceipt,
  verifyReceiptChain
} from "../src/index.js";

const fixedClock = () => "2026-07-29T08:00:00.000Z";
let nextId = 0;
const fixedId = () => `event-${++nextId}`;

function timerCapability(executions) {
  return {
    id: "device.timer.set",
    effect: "device-state",
    confirmation: "never",
    async execute(arguments_) {
      executions.push(arguments_);
      return { accepted: true };
    }
  };
}

function timerGrammar() {
  return createRegexStrategy({
    id: "timer-grammar",
    rules: [
      {
        capabilityId: "device.timer.set",
        pattern: /^set (?:a )?timer for (?<minutes>\d+) minutes?$/i,
        extract: (match) => ({
          durationSeconds: Number(match.groups.minutes) * 60
        })
      }
    ]
  });
}

test("executes a locally satisfiable timer request with zero cloud tokens", async () => {
  const executions = [];
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability(executions)],
    strategies: [timerGrammar()],
    policy: { allowNetwork: false, maxCloudTokens: 0 },
    clock: fixedClock,
    idFactory: fixedId
  });

  const result = await arbiter.run(
    {
      input: "set a timer for 10 minutes",
      modality: "voice",
      privacy: "local-only"
    },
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
  assert.equal(
    JSON.stringify(result.receipt).includes("set a timer for 10 minutes"),
    false
  );
  assert.equal(verifyDecisionReceipt(result.receipt), true);
});

test("uses the least expensive sufficient strategy regardless of input order", async () => {
  const executions = [];
  let cloudCalls = 0;
  const cloud = createDelegateStrategy(
    {
      id: "cloud-generalist",
      kind: "cloud-llm",
      execution: "cloud",
      network: true,
      estimatedCloudTokens: 120,
      estimatedEnergy: "provider-managed"
    },
    async () => {
      cloudCalls += 1;
      return {
        capabilityId: "device.timer.set",
        confidence: 0.99,
        arguments: { durationSeconds: 600 }
      };
    }
  );

  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability(executions)],
    strategies: [cloud, timerGrammar()]
  });

  const result = await arbiter.run(
    { input: "set a timer for 10 minutes" },
    { mode: "execute" }
  );

  assert.equal(result.decision.strategyId, "timer-grammar");
  assert.equal(cloudCalls, 0);
});

test("blocks cloud escalation for a local-only request", async () => {
  const executions = [];
  let cloudCalls = 0;
  const cloud = createDelegateStrategy(
    {
      id: "cloud-generalist",
      kind: "cloud-llm",
      execution: "cloud",
      network: true,
      estimatedCloudTokens: 80
    },
    async () => {
      cloudCalls += 1;
      return null;
    }
  );

  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability(executions)],
    strategies: [timerGrammar(), cloud]
  });

  const result = await arbiter.run({
    input: "please remind me when ten minutes have passed",
    privacy: "local-only"
  });

  assert.equal(result.outcome, "policy-blocked");
  assert.equal(cloudCalls, 0);
  assert.deepEqual(result.trace, [
    { strategyId: "timer-grammar", status: "abstained" },
    {
      strategyId: "cloud-generalist",
      status: "skipped",
      reason: "local-only-request"
    }
  ]);
});

test("requires confirmation for external effects", async () => {
  let sent = false;
  const strategy = createRegexStrategy({
    id: "message-grammar",
    rules: [
      {
        capabilityId: "message.send",
        pattern: /^send message$/i
      }
    ]
  });
  const arbiter = createInferenceArbiter({
    capabilities: [
      {
        id: "message.send",
        effect: "external-communication",
        confirmation: "risk-based",
        execute() {
          sent = true;
        }
      }
    ],
    strategies: [strategy]
  });

  const result = await arbiter.run(
    { input: "send message" },
    { mode: "execute" }
  );

  assert.equal(result.outcome, "confirmation-required");
  assert.equal(result.execution, null);
  assert.equal(sent, false);
});

test("detects receipt tampering and validates a receipt chain", async () => {
  const executions = [];
  const arbiter = createInferenceArbiter({
    capabilities: [timerCapability(executions)],
    strategies: [timerGrammar()],
    clock: fixedClock,
    idFactory: fixedId
  });

  const first = await arbiter.run({ input: "set a timer for 1 minute" });
  const second = await arbiter.run(
    { input: "set a timer for 2 minutes" },
    { previousReceiptDigest: first.receipt.receiptDigest }
  );

  assert.equal(verifyReceiptChain([first.receipt, second.receipt]), true);

  const tampered = structuredClone(second.receipt);
  tampered.decision.confidence = 0.1;
  assert.equal(verifyDecisionReceipt(tampered), false);
  assert.equal(verifyReceiptChain([first.receipt, tampered]), false);
});
