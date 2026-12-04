// A worked example: a small home assistant with three tiers.
//
//   1. deterministic       a timer grammar (regular expression)
//   2. conventional-ml     a tiny naive Bayes intent classifier, trained below
//   3. cloud-llm           a mocked cloud model (no network calls)
//
// It shows a request falling through the tiers, a local-only request that the
// policy keeps off the network, an action approved with a confirmation token,
// a verified receipt chain, route metrics, and threshold calibration.
//
// Run it with: node examples/assistant.mjs

import assert from "node:assert/strict";

import {
  calibrate,
  createDelegateStrategy,
  createInferenceArbiter,
  createRegexStrategy,
  summarizeReceipts,
  verifyReceiptChain
} from "../src/index.js";

// --- Capabilities: what the device can actually do -------------------------

const rooms = ["kitchen", "bedroom", "living room", "all"];
const lights = new Map(rooms.map((room) => [room, false]));
const outbox = [];

const capabilities = [
  {
    id: "device.timer.set",
    description: "Set a timer.",
    effect: "device-state",
    confirmation: "never",
    execute: ({ durationSeconds }) => ({ accepted: true, durationSeconds })
  },
  {
    id: "home.lights.set",
    description: "Switch the lights in a room on or off.",
    effect: "device-state",
    validateArguments: (args) => rooms.includes(args.room) && typeof args.on === "boolean",
    execute: ({ room, on }) => {
      lights.set(room, on);
      return { room, on };
    }
  },
  {
    id: "messages.send",
    description: "Send a text message to a contact.",
    // External communication always needs the user's confirmation.
    effect: "external-communication",
    validateArguments: (args) => typeof args.to === "string" && typeof args.text === "string",
    execute: (message) => {
      outbox.push(message);
      return { queued: true };
    }
  }
];

// --- Tier 1: a deterministic grammar ----------------------------------------

const unitSeconds = { second: 1, minute: 60, hour: 3600 };

const timerGrammar = createRegexStrategy({
  id: "timer-grammar",
  rules: [
    {
      capabilityId: "device.timer.set",
      pattern: /^set (?:a )?timer for (?<amount>\d+) (?<unit>second|minute|hour)s?$/i,
      extract: (match) => ({
        durationSeconds:
          Number(match.groups.amount) * unitSeconds[match.groups.unit.toLowerCase()]
      })
    }
  ]
});

// --- Tier 2: a conventional on-device classifier ----------------------------

// A multinomial naive Bayes classifier with add-one smoothing. Real
// deployments would ship a trained model; the point is that it is small,
// local, and returns a probability the arbiter can threshold.
function tokenize(text) {
  return text.toLowerCase().match(/[a-z]+/g) ?? [];
}

function trainNaiveBayes(examples) {
  const classes = new Map();
  const vocabulary = new Set();
  for (const [label, text] of examples) {
    const entry = classes.get(label) ?? { documents: 0, tokens: 0, counts: new Map() };
    entry.documents += 1;
    for (const token of tokenize(text)) {
      entry.tokens += 1;
      entry.counts.set(token, (entry.counts.get(token) ?? 0) + 1);
      vocabulary.add(token);
    }
    classes.set(label, entry);
  }

  return (text) => {
    // Words never seen in training carry no evidence either way.
    const tokens = tokenize(text).filter((token) => vocabulary.has(token));
    const logScores = [...classes].map(([label, entry]) => {
      let score = Math.log(entry.documents / examples.length);
      for (const token of tokens) {
        score += Math.log(((entry.counts.get(token) ?? 0) + 1) / (entry.tokens + vocabulary.size));
      }
      return [label, score];
    });
    const best = Math.max(...logScores.map(([, score]) => score));
    const total = logScores.reduce((sum, [, score]) => sum + Math.exp(score - best), 0);
    const [label, score] = logScores.reduce((left, right) => (right[1] > left[1] ? right : left));
    return { label, probability: Math.exp(score - best) / total };
  };
}

const classify = trainNaiveBayes([
  ["lights", "turn on the lights"],
  ["lights", "switch on the kitchen light"],
  ["lights", "lights on in the bedroom"],
  ["lights", "turn the living room lights on"],
  ["lights", "put the lights on"],
  ["lights", "turn off the lights"],
  ["lights", "switch off the kitchen light"],
  ["lights", "lights off in the bedroom"],
  ["lights", "turn the living room lights off"],
  ["lights", "kill the lights"],
  ["other", "tell sam I'm running late"],
  ["other", "what's the weather"],
  ["other", "send a message to alex"],
  ["other", "play some music"],
  ["other", "what time is it"],
  ["other", "remind me to call mom"]
]);

function lightsArguments(input) {
  const text = input.toLowerCase();
  const on = /\bon\b/.test(text) ? true : /\b(off|kill)\b/.test(text) ? false : null;
  const room = rooms.find((name) => name !== "all" && text.includes(name)) ?? "all";
  return on === null ? null : { room, on };
}

const intentClassifier = createDelegateStrategy(
  { id: "intent-classifier", kind: "conventional-ml", execution: "on-device", network: false },
  ({ request }) => {
    const { label, probability } = classify(request.input);
    const args = label === "lights" ? lightsArguments(request.input) : null;
    // Abstain rather than guess when the request is not about the lights.
    return args ? { capabilityId: "home.lights.set", confidence: probability, arguments: args } : null;
  }
);

// --- Tier 3: a cloud language model (mocked) ---------------------------------

// A real adapter would send request.input and the capability list to a model
// API, pass `signal` to the HTTP client, and map the reply to a candidate.
// This mock answers "tell <name> <message>" so the example runs offline.
const cloudModel = createDelegateStrategy(
  { id: "cloud-model", kind: "cloud-llm", execution: "cloud", estimatedCloudTokens: 350 },
  async ({ request }) => {
    const match = /^(?:tell|text) (?<to>\w+) (?<text>.+)$/i.exec(request.input);
    return match
      ? {
          capabilityId: "messages.send",
          confidence: 0.94,
          arguments: { to: match.groups.to, text: match.groups.text }
        }
      : null;
  }
);

// --- The arbiter -------------------------------------------------------------

const strategies = [timerGrammar, intentClassifier, cloudModel];
const arbiter = createInferenceArbiter({
  capabilities,
  strategies,
  policy: { allowNetwork: true, maxCloudTokens: 1000 },
  strategyTimeoutMs: 2000,
  // Number and link every receipt. After a restart, pass { head: lastReceipt }.
  receiptChain: true
});

const receipts = [];

async function run(request, options = {}) {
  const result = await arbiter.run(request, { mode: "execute", ...options });
  receipts.push(result.receipt);

  const route = result.trace
    .map(({ strategyId, status, reason }) => `${strategyId}: ${status}${reason ? ` (${reason})` : ""}`)
    .join(", ");
  const by = result.decision
    ? ` by ${result.decision.strategyKind}, confidence ${result.decision.confidence.toFixed(3)}`
    : "";
  console.log(`"${request.input}"${request.privacy === "local-only" ? " [local-only]" : ""}`);
  console.log(`  ${result.outcome}${by}`);
  console.log(`  route: ${route}\n`);
  return result;
}

// 1. The grammar answers; nothing else runs.
const timer = await run({ input: "Set a timer for 5 minutes", modality: "voice" });
assert.equal(timer.decision.strategyKind, "deterministic");
assert.deepEqual(timer.execution, { accepted: true, durationSeconds: 300 });

// 2. The grammar abstains and the on-device classifier answers.
const lamp = await run({ input: "turn on the kitchen lights" });
assert.equal(lamp.decision.strategyKind, "conventional-ml");
assert.equal(lights.get("kitchen"), true);

// 3. Both local tiers abstain, so the cloud model is asked. Sending a message
//    is external communication, so the arbiter asks for confirmation first.
const request = { input: "Tell Alex I'm running late" };
const pending = await run(request);
assert.equal(pending.outcome, "confirmation-required");
assert.equal(outbox.length, 0);

// The host shows the user exactly what will happen, then re-runs the request
// with the single-use token. The token only authorises this capability with
// these arguments.
console.log(`  ask the user: send "${pending.decision.arguments.text}" to ${pending.decision.arguments.to}? yes\n`);
const sent = await run(request, { confirmationToken: pending.confirmationToken });
assert.equal(sent.outcome, "selected");
assert.equal(sent.receipt.decision.confirmation, "confirmed");
assert.deepEqual(outbox, [{ to: "Alex", text: "I'm running late" }]);

// 4. The same request marked local-only never reaches the cloud.
const private_ = await run({ ...request, privacy: "local-only" });
assert.equal(private_.outcome, "policy-blocked");
assert.equal(private_.trace.at(-1).reason, "local-only-request");
assert.equal(outbox.length, 1);

// --- Receipts ----------------------------------------------------------------

// The head is kept apart from the log (in production, in tamper-resistant
// storage). Without it, deleting the newest receipts would go unnoticed.
const head = arbiter.receiptChainHead;
assert.equal(verifyReceiptChain(receipts, { head }), true);
assert.equal(verifyReceiptChain(receipts.slice(0, -1), { head }), false);
console.log(
  `receipt chain of ${receipts.length} verified against head #${head.sequence}; ` +
    "with the last receipt deleted it fails\n"
);

const summary = summarizeReceipts(receipts, { strategies, baselineCloudTokens: 350 });
console.log("route summary:");
console.log(JSON.stringify(summary, null, 2), "\n");
assert.equal(summary.resolvedOnDevice.count, 2);
assert.equal(summary.disclosure.cloudRequests, 2);
assert.equal(summary.disclosure.avoidedCloudTokens, 350 * 3);

// --- Calibration -------------------------------------------------------------

// Labelled examples measure the classifier at each threshold. Eight examples
// are far too few for a recommendation at 95% precision, so the report says
// so (recommendedThreshold is null) instead of guessing.
const report = await calibrate(
  [
    ["switch on the bedroom lights", { room: "bedroom", on: true }],
    ["turn off the living room lights", { room: "living room", on: false }],
    ["lights on", { room: "all", on: true }],
    ["kill the kitchen lights", { room: "kitchen", on: false }],
    ["turn the lights off in the bedroom", { room: "bedroom", on: false }],
    ["what's on the radio", null],
    ["play the news", null],
    ["send a message to sam", null]
  ].map(([input, args]) => ({
    request: { input },
    expected: args ? { capabilityId: "home.lights.set", arguments: args } : null
  })),
  [intentClassifier],
  { capabilities }
);

const [classifier] = report.strategies;
console.log("intent-classifier calibration:");
for (const point of classifier.curve) {
  console.log(
    `  threshold ${point.threshold.toPrecision(6)}: answered ${point.answered}/${report.examples}, ` +
      `precision ${point.precision === null ? "n/a" : point.precision.toFixed(2)}, ` +
      `lower bound ${point.precisionLowerBound === null ? "n/a" : point.precisionLowerBound.toFixed(2)}`
  );
}
console.log(
  `  current threshold ${classifier.currentThreshold}, recommended ${classifier.recommendedThreshold}`
);
assert.equal(classifier.recommendedThreshold, null);
