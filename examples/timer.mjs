import {
  createInferenceArbiter,
  createRegexStrategy,
  verifyDecisionReceipt
} from "../src/index.js";

const unitSeconds = {
  second: 1,
  seconds: 1,
  minute: 60,
  minutes: 60,
  hour: 3600,
  hours: 3600
};

const timerStrategy = createRegexStrategy({
  id: "local.timer.grammar",
  rules: [
    {
      capabilityId: "device.timer.set",
      pattern:
        /^(?:please\s+)?set\s+(?:a\s+)?timer\s+for\s+(?<amount>\d+)\s*(?<unit>seconds?|minutes?|hours?)$/i,
      extract(match) {
        return {
          durationSeconds:
            Number(match.groups.amount) * unitSeconds[match.groups.unit.toLowerCase()]
        };
      }
    }
  ]
});

const arbiter = createInferenceArbiter({
  capabilities: [
    {
      id: "device.timer.set",
      description: "Set a timer using an operating-system clock capability.",
      effect: "device-state",
      confirmation: "never",
      async execute({ durationSeconds }) {
        // A platform adapter would call the real operating-system clock API.
        return { accepted: true, durationSeconds };
      }
    }
  ],
  strategies: [timerStrategy],
  policy: {
    allowNetwork: false,
    maxCloudTokens: 0
  }
});

const result = await arbiter.run(
  {
    input: "Set a timer for 10 minutes",
    modality: "voice",
    privacy: "local-only"
  },
  { mode: "execute" }
);

console.log(
  JSON.stringify(
    {
      outcome: result.outcome,
      decision: result.decision,
      execution: result.execution,
      receiptValid: verifyDecisionReceipt(result.receipt),
      receipt: result.receipt
    },
    null,
    2
  )
);
