# Local-First Inference Arbiter

Local-First Inference Arbiter is a code-level reference package for deciding
whether a device request needs AI at all.

It treats a language model as one execution resource—not as the default
operating system. A request is offered to the least expensive sufficient route
first:

```text
deterministic capability
  → conventional on-device classifier
  → small on-device language model
  → cloud language model
```

The package has no user interface, runtime dependencies, telemetry, network
client, or bundled model. Platform adapters supply real device capabilities and
optional model-backed strategies.

## Core guarantee

The arbiter can enforce:

> Zero cloud-LLM inference and zero off-device disclosure for locally
> satisfiable requests.

“Zero tokens” is intentionally not claimed. Local speech recognition or a local
model may tokenize internally. The measurable boundary is cloud inference and
off-device disclosure.

## What the reference implements

- A strict route order from deterministic code to cloud LLM.
- Per-route confidence thresholds.
- Local-only requests and network policy.
- A cloud-token ceiling.
- Data classes that may not leave the device.
- Confirmation gates for external, financial, and physical-world effects.
- Auditable decision traces.
- Hash-chained decision receipts that omit raw requests and raw arguments.
- Repository provenance and a GitHub artifact-attestation workflow.

## Run it

Node.js 20.11 or newer is required. There are no dependencies to install.

```bash
npm test
npm run example
npm run provenance:verify
```

Or run every check:

```bash
npm run verify
```

## Minimal use

```js
import {
  createInferenceArbiter,
  createRegexStrategy
} from "local-first-inference-arbiter";

const timerGrammar = createRegexStrategy({
  id: "local.timer.grammar",
  rules: [{
    capabilityId: "device.timer.set",
    pattern: /^set a timer for (?<minutes>\d+) minutes?$/i,
    extract: (match) => ({
      durationSeconds: Number(match.groups.minutes) * 60
    })
  }]
});

const arbiter = createInferenceArbiter({
  capabilities: [{
    id: "device.timer.set",
    effect: "device-state",
    confirmation: "never",
    execute: ({ durationSeconds }) =>
      deviceClock.setTimer(durationSeconds)
  }],
  strategies: [timerGrammar],
  policy: {
    allowNetwork: false,
    maxCloudTokens: 0
  }
});

const result = await arbiter.run({
  input: "set a timer for 10 minutes",
  modality: "voice",
  privacy: "local-only"
}, {
  mode: "execute"
});
```

The accepted decision reports `cloudTokens: 0` and `network: false`.

## Strategy contract

A strategy returns either a candidate or `null` to abstain:

```js
{
  capabilityId: "device.timer.set",
  confidence: 1,
  arguments: { durationSeconds: 600 }
}
```

Use `createRegexStrategy` for exact command grammars. Use
`createDelegateStrategy` to adapt a conventional classifier, local model, or
cloud model. Delegate strategies declare their execution location, network
requirement, and estimated cloud-token use before they are eligible to run.

The package sorts strategies by kind even if they are supplied in another
order. A cloud model therefore cannot race or pre-empt a deterministic route.

## Decision receipts

Every result includes a receipt with:

- a SHA-256 digest of the request rather than the raw request;
- a digest of extracted arguments rather than the raw arguments;
- the selected strategy, capability, confidence, and declared cost;
- skipped, rejected, and abstaining routes;
- an optional link to the previous receipt; and
- a digest covering the complete receipt body.

Receipts prove internal consistency and support tamper detection. They do not
prove that a device honestly executed the declared code. Production deployments
should sign receipts with a hardware-backed device key or remote attestation
identity when that stronger claim is required.

## Safety boundary

The arbiter assumes that registered capabilities and strategy adapters are
trusted code. It does not sandbox them. It also does not treat model confidence
as calibrated automatically; thresholds must be evaluated against
deployment-specific data.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the control flow and
[THREAT_MODEL.md](THREAT_MODEL.md) for explicit non-claims.

## Independence and provenance

This is an independent concept created by Lorenzo le Ray in Johannesburg,
South Africa. It is not affiliated with or endorsed by Google, Apple, Samsung,
OpenAI, or any device or model provider.

- Provenance date: 29 July 2026
- Project UUID: `c2c09b18-964c-4cbc-af36-10fe664afb33`

See [PROVENANCE.json](PROVENANCE.json), [GITHUB_SETUP.md](GITHUB_SETUP.md),
[NOTICE.md](NOTICE.md), and [COPYRIGHT.md](COPYRIGHT.md).

## Repository use

No open-source licence is granted. The permitted use is stated in
[COPYRIGHT.md](COPYRIGHT.md).
