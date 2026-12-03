import assert from "node:assert/strict";
import test from "node:test";

import { createInferenceArbiter, createRegexStrategy } from "../src/index.js";
import { cloudSpy } from "./helpers.mjs";

function messageGrammar() {
  return createRegexStrategy({
    id: "message-grammar",
    rules: [
      {
        capabilityId: "message.send",
        pattern: /^send "(?<text>[^"]+)" to (?<to>\w+)$/i
      }
    ]
  });
}

function messageCapability(sent, overrides = {}) {
  return {
    id: "message.send",
    effect: "external-communication",
    confirmation: "risk-based",
    execute(arguments_) {
      sent.push(arguments_);
      return { delivered: true };
    },
    ...overrides
  };
}

function arbiterFor(capability, options = {}) {
  return createInferenceArbiter({
    capabilities: [capability],
    strategies: [messageGrammar()],
    ...options
  });
}

const request = { input: 'send "hello" to bob' };

test("requires confirmation for external effects and issues a token", async () => {
  const sent = [];
  const arbiter = arbiterFor(messageCapability(sent));

  const result = await arbiter.run(request, { mode: "execute" });

  assert.equal(result.outcome, "confirmation-required");
  assert.equal(result.execution, null);
  assert.equal(typeof result.confirmationToken, "string");
  assert.equal(result.receipt.decision.confirmation, "required");
  assert.equal(JSON.stringify(result.receipt).includes(result.confirmationToken), false);
  assert.deepEqual(sent, []);
});

test("a matching token executes exactly once", async () => {
  const sent = [];
  const arbiter = arbiterFor(messageCapability(sent));
  const { confirmationToken } = await arbiter.run(request);

  const confirmed = await arbiter.run(request, { mode: "execute", confirmationToken });
  const replayed = await arbiter.run(request, { mode: "execute", confirmationToken });

  assert.equal(confirmed.outcome, "selected");
  assert.equal(confirmed.receipt.decision.confirmation, "confirmed");
  assert.equal(confirmed.confirmationToken, null);
  assert.equal(replayed.outcome, "confirmation-required");
  assert.deepEqual(sent, [{ text: "hello", to: "bob" }]);
});

test("a token does not authorise different arguments", async () => {
  const sent = [];
  const arbiter = arbiterFor(messageCapability(sent));
  const { confirmationToken } = await arbiter.run(request);

  const result = await arbiter.run(
    { input: 'send "hello" to mallory' },
    { mode: "execute", confirmationToken }
  );

  assert.equal(result.outcome, "confirmation-required");
  assert.notEqual(result.confirmationToken, confirmationToken);
  assert.deepEqual(sent, []);
});

test("a token does not authorise what a nondeterministic model picks on the re-run", async () => {
  const sent = [];
  const picks = [
    { capabilityId: "message.send", confidence: 0.95, arguments: { text: "hi", to: "bob" } },
    { capabilityId: "message.send", confidence: 0.95, arguments: { text: "hi", to: "everyone" } }
  ];
  const { strategy: cloud } = cloudSpy(() => picks.shift());
  const arbiter = createInferenceArbiter({
    capabilities: [messageCapability(sent)],
    strategies: [cloud]
  });

  const first = await arbiter.run({ input: "say hi to bob" });
  const second = await arbiter.run(
    { input: "say hi to bob" },
    { mode: "execute", confirmationToken: first.confirmationToken }
  );

  assert.equal(second.outcome, "confirmation-required");
  assert.deepEqual(sent, []);
});

test("a presented token is consumed even when it does not match", async () => {
  const sent = [];
  const arbiter = arbiterFor(messageCapability(sent));
  const { confirmationToken } = await arbiter.run(request);

  await arbiter.run({ input: 'send "x" to eve' }, { mode: "execute", confirmationToken });
  const result = await arbiter.run(request, { mode: "execute", confirmationToken });

  assert.equal(result.outcome, "confirmation-required");
  assert.deepEqual(sent, []);
});

test("tokens are ignored and not consumed in decide mode", async () => {
  const sent = [];
  const arbiter = arbiterFor(messageCapability(sent));
  const { confirmationToken } = await arbiter.run(request);

  const decided = await arbiter.run(request, { confirmationToken });
  const executed = await arbiter.run(request, { mode: "execute", confirmationToken });

  assert.equal(decided.outcome, "confirmation-required");
  assert.equal(executed.outcome, "selected");
  assert.equal(sent.length, 1);
});

test("tokens expire after confirmationTtlMs", async () => {
  const sent = [];
  let now = Date.parse("2026-07-29T08:00:00.000Z");
  const arbiter = arbiterFor(messageCapability(sent), {
    clock: () => new Date(now).toISOString(),
    policy: { confirmationTtlMs: 1_000 }
  });
  const { confirmationToken } = await arbiter.run(request);

  now += 1_000;
  const result = await arbiter.run(request, { mode: "execute", confirmationToken });

  assert.equal(result.outcome, "confirmation-required");
  assert.deepEqual(sent, []);
});

test("tokens are bound to the arbiter that issued them", async () => {
  const sent = [];
  const issuer = arbiterFor(messageCapability(sent));
  const other = arbiterFor(messageCapability(sent));
  const { confirmationToken } = await issuer.run(request);

  const result = await other.run(request, { mode: "execute", confirmationToken });

  assert.equal(result.outcome, "confirmation-required");
});

test("context.confirmed is rejected rather than silently trusted", async () => {
  const arbiter = arbiterFor(messageCapability([]));
  await assert.rejects(
    arbiter.run(request, { mode: "execute", context: { confirmed: true } }),
    /context\.confirmed is no longer supported/
  );
});

test("confirmation rules fail closed", async () => {
  const cases = [
    // [capability overrides, expected outcome]
    [{ effect: "read-only", confirmation: "risk-based" }, "selected"],
    [{ effect: "device-state", confirmation: undefined }, "selected"],
    [{ effect: "finance", confirmation: "risk-based" }, "confirmation-required"],
    [{ effect: undefined, confirmation: "risk-based" }, "confirmation-required"],
    [{ effect: undefined, confirmation: undefined }, "confirmation-required"],
    [{ effect: "financial", confirmation: "never" }, "confirmation-required"],
    [{ effect: "physical-world", confirmation: "never" }, "confirmation-required"],
    [{ effect: "custom", confirmation: "never" }, "selected"],
    [{ effect: "read-only", confirmation: "always" }, "confirmation-required"]
  ];

  for (const [overrides, expected] of cases) {
    const arbiter = arbiterFor(messageCapability([], overrides));
    const result = await arbiter.run(request, { mode: "execute" });
    assert.equal(result.outcome, expected, JSON.stringify(overrides));
  }
});

test("policy can widen auto-approved effects but not lower the confirmation floor", async () => {
  const custom = arbiterFor(messageCapability([], { effect: "notify" }), {
    policy: { autoApprovedEffects: ["notify"] }
  });
  assert.equal((await custom.run(request)).outcome, "selected");

  const overlapping = arbiterFor(messageCapability([], { effect: "financial" }), {
    policy: { autoApprovedEffects: ["financial"] }
  });
  assert.equal((await overlapping.run(request)).outcome, "confirmation-required");
});
