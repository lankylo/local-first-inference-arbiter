// Compile-only checks that index.d.ts matches the intended public API.
// Run with `npm run typecheck`. Nothing here executes.

import {
  calibrate,
  CapabilityExecutionError,
  createDelegateStrategy,
  createInferenceArbiter,
  createRegexStrategy,
  summarizeReceipts,
  verifyReceiptChain,
  type ArbitrationResult,
  type Capability,
  type DecisionReceipt,
  type Effect
} from "../index.js";

interface TimerArguments {
  durationSeconds: number;
}

const timer: Capability<TimerArguments, { accepted: boolean }> = {
  id: "device.timer.set",
  effect: "device-state",
  confirmation: "never",
  validateArguments: (args) => typeof args.durationSeconds === "number",
  execute: ({ durationSeconds }) => ({ accepted: durationSeconds > 0 })
};

const grammar = createRegexStrategy({
  id: "timer-grammar",
  rules: [
    {
      capabilityId: "device.timer.set",
      pattern: /^set a timer for (?<minutes>\d+) minutes?$/i,
      extract: (match) => ({ durationSeconds: Number(match.groups?.minutes) * 60 })
    }
  ]
});

const cloud = createDelegateStrategy(
  {
    id: "cloud",
    kind: "cloud-llm",
    execution: "cloud",
    estimatedCloudTokens: 100
  },
  async ({ signal }) => (signal.aborted ? null : null)
);

const arbiter = createInferenceArbiter({
  capabilities: [timer],
  strategies: [grammar, cloud],
  policy: { allowNetwork: true, autoApprovedEffects: ["read-only"], confirmationTtlMs: 60_000 },
  digestKey: "a-digest-key-that-is-at-least-32-bytes-long",
  strategyTimeoutMs: 2_000,
  onStrategyError: (_error, { strategyId, kind }) => void [strategyId, kind],
  classifyData: async ({ request, signal }) =>
    signal.aborted || !request.input.includes("pulse") ? [] : ["health"]
});

async function usage(): Promise<void> {
  const first: ArbitrationResult = await arbiter.run({ input: "send it", privacy: "local-only" });
  if (first.confirmationToken !== null) {
    await arbiter.run(
      { input: "send it" },
      { mode: "execute", confirmationToken: first.confirmationToken }
    );
  }
  verifyReceiptChain([first.receipt], { previousReceiptDigest: null });
  const chained = createInferenceArbiter({
    capabilities: [timer],
    strategies: [grammar],
    receiptChain: { head: first.receipt.sequence === null ? null : { sequence: first.receipt.sequence, receiptDigest: first.receipt.receiptDigest } }
  });
  const head = chained.receiptChainHead;
  if (head) {
    verifyReceiptChain([first.receipt], { head, previousSequence: head.sequence - 1 });
  }
  const status: "not-configured" | "completed" | "failed" = first.receipt.request.dataClassification;
  void [status, first.receipt.request.detectedDataClasses.length];

  try {
    await arbiter.run({ input: "x" }, { mode: "execute" });
  } catch (error) {
    if (error instanceof CapabilityExecutionError) {
      void error.receipt.decision?.confirmation;
    }
  }
}
void usage;

const customEffect: Effect = "custom-effect";
void customEffect;

// @ts-expect-error misspelled privacy mode
void arbiter.run({ input: "x", privacy: "local_only" });

createDelegateStrategy(
  // @ts-expect-error a cloud strategy cannot declare network: false
  { id: "c", kind: "cloud-llm", execution: "cloud", network: false, estimatedCloudTokens: 1 },
  async () => null
);

createDelegateStrategy(
  // @ts-expect-error a local kind cannot run in the cloud
  { id: "l", kind: "local-small-model", execution: "cloud" },
  async () => null
);

async function measurement(receipts: DecisionReceipt[]): Promise<void> {
  const report = await calibrate(
    [
      { request: { input: "set a timer for 1 minute" }, expected: { capabilityId: "device.timer.set" } },
      { request: { input: "hello" }, expected: null }
    ],
    [grammar, cloud],
    { capabilities: [timer], targetPrecision: 0.99, thresholds: [0.9, 0.95] }
  );
  const first = report.strategies[0];
  const threshold: number | null = first?.recommendedThreshold ?? null;
  void threshold;

  const summary = summarizeReceipts(receipts, { strategies: [grammar, cloud], baselineCloudTokens: 400 });
  const share: number | null = summary.resolvedOnDevice.share;
  void [share, summary.disclosure?.avoidedCloudTokens, summary.resolvedBy["cloud-llm"]];

  // @ts-expect-error expected is required; use null for "no capability"
  await calibrate([{ request: { input: "x" } }], [grammar]);
}
void measurement;
