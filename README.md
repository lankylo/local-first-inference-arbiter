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

## Install

Node.js 20.11 or newer is required. The package has no runtime dependencies.

```bash
npm install local-first-inference-arbiter
```

Each version is published from GitHub Actions with npm provenance, which links
the package on npm to the commit and workflow that built it. Check it after
installing with:

```bash
npm audit signatures
```

## Run the checks

From a clone of the repository:

```bash
npm test
npm run example
npm run provenance:verify
```

Or run every check:

```bash
npm run verify
```

`npm run example` runs [`examples/timer.mjs`](examples/timer.mjs) and the worked
example in [`examples/assistant.mjs`](examples/assistant.mjs). The worked example
has a timer grammar, a small naive Bayes intent classifier, and a mocked cloud
model. It shows a request falling through the tiers, a `local-only` request
kept off the network, a message approved with a confirmation token, a verified
receipt chain, route metrics, and threshold calibration. It checks its own
results, so CI fails if any of that behaviour changes.

`npm run typecheck` checks `index.d.ts` against `tests/types-check.ts`. It
downloads TypeScript through `npx` and runs in CI.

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

Contradictory declarations are rejected when the arbiter is built:

- `deterministic`, `conventional-ml`, and `local-small-model` must run
  `on-device`; `cloud-llm` must run in the `cloud`.
- A cloud strategy always counts as using the network and cannot declare
  `network: false`.
- A cloud strategy must declare a finite `estimatedCloudTokens`; an on-device
  strategy cannot declare any.

A candidate is accepted only when:

- `confidence` is a finite number from 0 to 1 and meets the route threshold;
- `arguments` is a JSON-compatible object (no `undefined`, `NaN`, `Date`, or
  other class instances); and
- the capability's optional `validateArguments(arguments)` returns exactly
  `true`.

Otherwise the route is recorded as `rejected` and the next eligible route runs.
The capability receives a deep-frozen copy of the arguments, identical to what
the receipt digests.

Each strategy receives an `AbortSignal`. Set `timeoutMs` on a strategy, or
`strategyTimeoutMs` on the arbiter, so a hung model cannot block a request; a
timed-out route is recorded as `failed` with reason `strategy-timeout`. Pass
`onStrategyError` to log adapter errors, which are never written to receipts.

## Policy defaults fail closed

- A request `privacy`, `modality`, or `dataClasses` value that is not
  recognised throws a `TypeError` rather than falling back to `standard`.
- `local-only` requests and denied data classes block every route that runs in
  the cloud **or** declares `network: true`, including on-device strategies.
- `allowNetwork: false` blocks the same set of routes.

## Detecting data classes

Declared `dataClasses` only protect a request if the caller remembers to set
them. Pass `classifyData` to tag requests on the device before routing:

```js
const arbiter = createInferenceArbiter({
  capabilities,
  strategies,
  classifyData: ({ request }) =>
    /\b(heart rate|blood pressure|diagnos\w*|prescription)\b/i.test(request.input)
      ? ["health"]
      : []
});
```

- It runs before any strategy, receives `{ request, context, signal }`, and
  returns an array of class names. Those classes are added to the request's
  declared `dataClasses`; a classifier can never remove one.
- Strategies see the combined list, and `cloudDeniedDataClasses` (default
  `health`, `biometric`, `credential`) blocks cloud and networked routes as
  usual.
- It fails closed. If it throws, times out (`strategyTimeoutMs`), or returns
  anything but an array of strings, every route that runs in the cloud or uses
  the network is skipped with reason `data-classification-failed`; offline
  on-device routes still run. The error goes to `onStrategyError` with
  `strategyId: "classifyData"` and `kind: "data-classifier"`.
- Like strategies and capabilities, it is trusted code and must itself run on
  the device. A keyword list is a floor, not a guarantee: callers should still
  declare the classes they know about.

`calibrate` does not run `classifyData`; declare `dataClasses` on calibration
examples that need them.

## Confirmation

Confirmation is decided per capability:

| `confirmation` | Effect in `confirmationEffects` | Effect in `autoApprovedEffects` | Any other effect, or none |
| --- | --- | --- | --- |
| `always` | confirm | confirm | confirm |
| `risk-based` (default) | confirm | run | confirm |
| `never` | confirm | run | run |

`confirmationEffects` (default: external communication, financial,
physical-world) is a floor that `never` cannot lower. `autoApprovedEffects`
defaults to `read-only` and `device-state`, so a misspelled effect asks first.

A `confirmation-required` result carries a `confirmationToken`. After the user
approves that specific action, run the request again in `execute` mode with the
token:

```js
const pending = await arbiter.run(request, { mode: "execute" });
if (pending.outcome === "confirmation-required" && (await askUser(pending.decision))) {
  await arbiter.run(request, {
    mode: "execute",
    confirmationToken: pending.confirmationToken
  });
}
```

The token authorises only the same capability with the same arguments. If a
model picks anything different on the second run, a new confirmation is
required. Tokens are single-use, held in the arbiter's memory, expire after
`policy.confirmationTtlMs` (default five minutes), and are never written to
receipts. `context.confirmed` is no longer accepted.

If a capability's `execute` throws, the arbiter throws a
`CapabilityExecutionError` whose `receipt` records the decision; the receipt is
always created before anything executes.

## Decision receipts

Every result includes a receipt with:

- a SHA-256 digest of the request rather than the raw request;
- a digest of extracted arguments rather than the raw arguments;
- the selected strategy, capability, confidence, and declared cost;
- skipped, rejected, and abstaining routes;
- whether confirmation was not required, required, or given;
- the declared and detected data classes (labels such as `health`, never
  content), and whether `classifyData` ran, was not configured, or failed;
- an optional link to the previous receipt and sequence number; and
- a digest covering the complete receipt body.

Short requests such as "set a timer for 1 minute" can be recovered from a plain
SHA-256 digest by guessing. Pass a `digestKey` of at least 32 bytes to the
arbiter to make request and argument digests HMAC-SHA-256 instead.

`verifyReceiptChain(receipts)` checks a chain from its first receipt. To check
a later segment, pass the digest of the receipt before it:
`verifyReceiptChain(segment, { previousReceiptDigest })`.

### Numbered receipt chains

With `receiptChain: true` the arbiter links receipts itself and numbers them
1, 2, 3, … in the `sequence` field, so the caller no longer passes
`previousReceiptDigest`. Verification then rejects gaps and reordering, and a
chain checked from its beginning must start at 1.

The hash chain alone cannot show that the newest receipts were deleted: what is
left is still a valid, shorter chain. Keep `arbiter.receiptChainHead` (the last
sequence number and digest) somewhere separate from the receipt log, such as
tamper-resistant storage or a periodic timestamped anchor, and pass it as
`head`:

```js
const arbiter = createInferenceArbiter({ capabilities, strategies, receiptChain: true });
// ... runs ...
const head = arbiter.receiptChainHead; // { sequence, receiptDigest }

verifyReceiptChain(receipts, { head }); // false if receipts were removed from the end
```

After a restart, resume the chain with `receiptChain: { head: lastStoredReceipt }`
(or the saved head), and the next receipt continues the numbering. To verify a
numbered segment, pass `previousReceiptDigest` and `previousSequence` from the
receipt before it.

The head is only as trustworthy as where it is kept. On a device that an
attacker fully controls, a production design should hold the counter in
hardware and sign the head (see [THREAT_MODEL.md](THREAT_MODEL.md)).

Receipts prove internal consistency and support tamper detection. They do not
prove that a device honestly executed the declared code. Production deployments
should sign receipts with a hardware-backed device key or remote attestation
identity when that stronger claim is required.

## Calibrating thresholds

The default thresholds (0.99 deterministic, 0.92 conventional ML, 0.88 local
model, 0.82 cloud) are starting points, not measurements. `calibrate` runs your
strategies over labelled examples and reports, for each strategy, how many
examples it would take and how many it would get right at each threshold:

```js
import { calibrate } from "local-first-inference-arbiter";

const report = await calibrate(
  [
    {
      request: { input: "set a timer for 10 minutes" },
      expected: { capabilityId: "device.timer.set", arguments: { durationSeconds: 600 } }
    },
    // null: no capability should handle this request.
    { request: { input: "what's the meaning of life" }, expected: null }
    // ...
  ],
  [timerGrammar, intentClassifier, localModel],
  { capabilities, policy, targetPrecision: 0.95 }
);

for (const strategy of report.strategies) {
  console.log(strategy.strategyId, strategy.current, strategy.recommendedThreshold);
}
```

Each point on a strategy's `curve` gives `coverage` (the share of all examples
it would take), `precision` (the share of those it got right), and
`precisionLowerBound`, the lower end of a 95% Wilson interval. The recommended
threshold is the lowest one whose lower bound meets `targetPrecision`, so a
small sample cannot produce a confident recommendation: with every answer
correct, a 0.95 target needs at least 73 answered examples. When there is not
enough evidence, `recommendedThreshold` is `null`.

A candidate counts as correct when it names the expected capability and, if
`expected.arguments` is given, the same arguments. Candidates the arbiter would
reject (invalid confidence, unknown capability, invalid arguments) never count
as answers. Calibration applies the policy as the arbiter does: an example a
strategy may not see, such as a `local-only` request and a cloud strategy, is
counted as `skipped` and never sent to it. Strategies run one example at a
time.

Each strategy is measured on every example. In the arbiter a strategy only sees
requests that cheaper strategies did not take, so confirm thresholds against
real traffic with `summarizeReceipts`.

## Measuring routes

`summarizeReceipts` turns stored receipts into the numbers behind the core
guarantee: which tier resolved each request and how many requests reached the
cloud.

```js
import { summarizeReceipts, verifyReceiptChain } from "local-first-inference-arbiter";

if (verifyReceiptChain(receipts)) {
  const summary = summarizeReceipts(receipts, {
    strategies: [timerGrammar, intentClassifier, localModel, cloudModel],
    baselineCloudTokens: 400
  });
  // summary.resolvedOnDevice.share: share of runs resolved without the cloud
  // summary.disclosure.offDeviceRequests: runs where a cloud or networked route ran
  // summary.disclosure.avoidedCloudTokens: 400 for every run that never reached the cloud
}
```

Without `strategies` the summary still reports outcomes, the tier that
resolved each request, and per-route counts; `disclosure` is then `null`.
Receipts record only strategy ids, so a receipt that names a strategy missing
from `strategies` throws rather than being counted as on-device. Counts are per
receipt, that is per `arbiter.run` call: a request that needed confirmation has
two receipts.

## Related work

Each part of the arbiter has precedents. What it adds is the combination for
on-device assistants:
- tiers ordered by where they run;
- policy checked before a tier sees the request, not after;
- a receipt for every decision.

**Cascades and routers.** Viola and Jones's face detector
([CVPR 2001](https://doi.org/10.1109/CVPR.2001.990517)) made the cascade a
standard pattern: cheap classifiers reject most inputs early, so expensive ones
rarely run. Several systems apply the same idea to language models:
- [FrugalGPT](https://arxiv.org/abs/2305.05176) (Chen, Zaharia and Zou; TMLR
  2024) queries cheaper LLMs first and stops when a learned scorer trusts the
  answer.
- [RouteLLM](https://arxiv.org/abs/2406.18665) (Ong et al.; ICLR 2025) trains
  routers that send each query to a weak or a strong model.
- [Hybrid LLM](https://arxiv.org/abs/2404.14618) (Ding et al.; ICLR 2024) does
  the same, framed as edge versus cloud.
- [RouterBench](https://arxiv.org/abs/2403.12031) (Hu et al., 2024) benchmarks
  routers like these.

These systems trade cost against quality among language models. The arbiter
differs in three ways:
- it starts below them, with deterministic code and conventional classifiers;
- it uses a fixed order rather than a learned router;
- privacy is a precondition: a route the policy forbids never sees the request,
  however well it might answer.

**On-device first, cloud when needed.** Android runs
[Gemini Nano](https://developer.android.com/ai/gemini-nano) in the AICore system
service, and the same documentation describes hybrid inference that falls back
to Gemini in the cloud. Apple's
[Private Cloud Compute](https://security.apple.com/blog/private-cloud-compute/)
(2024) makes the cloud tier itself verifiable: devices send data only to nodes
that can attest they run publicly listed software. The arbiter is
platform-neutral and provides neither guarantee. It decides whether a request
needs a model at all, and records why.

**Calibration and abstention.** Guo et al.
([ICML 2017](https://proceedings.mlr.press/v70/guo17a.html)) showed that modern
neural networks are often poorly calibrated, which is why the default
thresholds are only starting points. Selective classification (Geifman and
El-Yaniv,
[NeurIPS 2017](https://proceedings.neurips.cc/paper_files/paper/2017/hash/4a8423d5e91fda00bb7e46540e2b0cf1-Abstract.html))
abstains so as to hold a target risk with high probability. `calibrate` applies
a simpler form of that idea: it uses the Wilson score interval (Wilson,
[JASA 1927](https://doi.org/10.1080/01621459.1927.10502953)) to require evidence
of precision before it recommends a threshold.

**Confirming consequential actions.** The
[Model Context Protocol tools specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
recommends that a human can always deny a tool call, and that clients confirm
sensitive operations and log tool use. Confirmation tokens enforce the first
two for one capability and its exact arguments; receipts are the log.

**Tamper-evident logs.**
- Schneier and Kelsey
  ([ACM TISSEC 1999](https://doi.org/10.1145/317087.317089)) designed audit logs
  whose entries, once written before a compromise, cannot be read, changed or
  deleted without detection.
- Crosby and Wallach
  ([USENIX Security 2009](https://www.usenix.org/conference/usenixsecurity09/technical-sessions/presentation/efficient-data-structures-tamper-evident))
  replace hash chains, which take linear time to audit, with a Merkle "history
  tree" that gives logarithmic proofs.
- Certificate Transparency
  ([RFC 6962](https://www.rfc-editor.org/rfc/rfc6962), now superseded by
  [RFC 9162](https://www.rfc-editor.org/rfc/rfc9162)) runs public, append-only
  Merkle logs.

Receipts use the simplest of these designs, a numbered hash chain, which suits
a single device's log. A deployment that audits many devices or needs short
proofs should anchor chain heads in a Merkle log of that kind.

## Safety boundary

The arbiter assumes that registered capabilities and strategy adapters are
trusted code. It does not sandbox them. It also does not treat model confidence
as calibrated automatically; thresholds must be evaluated against
deployment-specific data (see [Calibrating thresholds](#calibrating-thresholds)).

See [ARCHITECTURE.md](ARCHITECTURE.md) for the control flow and
[THREAT_MODEL.md](THREAT_MODEL.md) for explicit non-claims.

## Independence and provenance

This is an independent concept created by Lorenzo le Ray in Johannesburg,
South Africa. It is not affiliated with or endorsed by Google, Apple, Samsung,
OpenAI, or any device or model provider.

- Provenance date: 29 July 2026
- Project UUID: `c2c09b18-964c-4cbc-af36-10fe664afb33`

The original July 2026 source archive, its checksum, and its GitHub attestation
are attached to the
[`v0.1.0-original-concept`](https://github.com/lankylo/local-first-inference-arbiter/releases/tag/v0.1.0-original-concept)
release. Verify it with:

```bash
gh attestation verify local-first-inference-arbiter-a5787e90837e.zip \
  -R lankylo/local-first-inference-arbiter
```

See [PROVENANCE.json](PROVENANCE.json), [GITHUB_SETUP.md](GITHUB_SETUP.md),
[NOTICE.md](NOTICE.md), and [COPYRIGHT.md](COPYRIGHT.md).

## Licence

Licensed under the [Apache License, Version 2.0](LICENSE). Redistributions must
keep the copyright notice and the attribution in [NOTICE](NOTICE). See
[COPYRIGHT.md](COPYRIGHT.md) for details.
