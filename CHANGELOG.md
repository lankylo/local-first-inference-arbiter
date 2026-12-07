# Changelog

## 0.5.0

Numbered receipt chains, a related-work section, and the creator credited by
GitHub handle. Receipts move to schema 1.3.

### Added

- `receiptChain` arbiter option. The arbiter links its own receipts and numbers
  them 1, 2, 3, … in a new `sequence` field; `{ head }` resumes a chain after a
  restart. `arbiter.receiptChainHead` returns the last sequence and digest.
- `verifyReceiptChain` rejects gaps, reordering and mixed numbered and
  unnumbered receipts, accepts `previousSequence` for segments, and accepts a
  separately kept `head` to detect receipts deleted from the end.
- A "Related work" section in the README covering cascades and LLM routers,
  on-device-first platforms, calibration and abstention, confirmation of
  consequential actions, and tamper-evident logs.

### Changed

- Receipt `schemaVersion` is `"1.3"` and every receipt has `sequence` (`null`
  unless `receiptChain` is on). Older receipts still verify.
- `RunOptions.previousReceiptDigest` throws when `receiptChain` is on.
- The creator is named by GitHub handle (lankylo) in NOTICE, COPYRIGHT.md,
  NOTICE.md, the README and `package.json`. `PROVENANCE.json` no longer stores
  the creator's name and location in plain text; its master digest still
  commits to them, and `npm run provenance:verify` checks them when
  `PROVENANCE_CREATOR` and `PROVENANCE_LOCATION` are set.

## 0.4.0

Threshold calibration, route metrics, on-device data-class detection, and a
worked example. Receipts move to schema 1.2.

### Added

- `calibrate(examples, strategies, options)` measures each strategy's coverage
  and precision at each confidence threshold on labelled examples, and
  recommends the lowest threshold whose 95% Wilson lower bound on precision
  meets `targetPrecision` (default 0.95). It applies the policy, so examples a
  strategy may not see, such as `local-only` requests and cloud strategies, are
  never sent to it.
- `summarizeReceipts(receipts, options)` reports outcomes, the tier that
  resolved each run, per-route counts and, given the strategies, how many runs
  reached a cloud or networked route and the cloud tokens avoided.
- `examples/assistant.mjs`, a worked example with three tiers (a grammar, a
  naive Bayes classifier and a mocked cloud model) covering fall-through,
  `local-only` blocking, confirmation tokens, receipts, route metrics and
  calibration. `npm run example` and CI run it.
- `classifyData`, an optional on-device data classifier that runs before
  routing. It can add data classes but never remove them, and if it fails,
  every route that could disclose the request is skipped
  (`data-classification-failed`).

### Changed

- Receipt `schemaVersion` is `"1.2"`. `request` now records `dataClasses`
  (declared and detected, sorted), `detectedDataClasses`, and
  `dataClassification` (`not-configured`, `completed` or `failed`).
- Strategies receive a frozen copy of the request whose `dataClasses` include
  any detected classes.

## 0.3.1

No code changes. Published from GitHub Actions through npm trusted publishing
(OIDC) instead of a long-lived npm token, which the workflow no longer uses.

## 0.3.0

First version published to npm. No code changes since 0.2.0.

- Licensed under the Apache License, Version 2.0 (`LICENSE`, `NOTICE`),
  replacing the previous evaluation-only terms. `COPYRIGHT.md`, `NOTICE.md`,
  the README and `package.json` are updated to match.
- Published to npm as `local-first-inference-arbiter` from GitHub Actions with
  provenance (`.github/workflows/publish.yml`, run when a release is
  published). `package.json` gains repository, homepage, bugs, keywords and
  author fields, and is no longer private.
- The README links to the original concept release and its attestation, and
  explains how to install the package and check its provenance.

## 0.2.0

Policy and confirmation now fail closed. Several changes are breaking.

### Breaking

- `context.confirmed` is rejected. Confirmation uses a single-use
  `confirmationToken` returned by a `confirmation-required` result and passed
  back as `RunOptions.confirmationToken`. The token is bound to the capability
  and its arguments, so a model cannot change the action after approval.
- Capabilities with a missing or unrecognised `effect` now require confirmation
  under the default `risk-based` mode. Add effects to
  `policy.autoApprovedEffects` to allow them.
- `confirmation: "never"` no longer bypasses `policy.confirmationEffects`.
- Strategy kind and execution location must agree, cloud strategies cannot
  declare `network: false`, and on-device strategies cannot declare cloud
  tokens.
- Unknown request `privacy` or `modality` values, malformed `dataClasses`, and
  malformed policy values throw `TypeError`.
- Candidate arguments must be JSON-compatible objects; `Date` and other class
  instances are rejected rather than hashed as `{}`.
- Receipt `schemaVersion` is `"1.1"` and `decision.confirmation` records
  whether confirmation was not required, required, or given.

### Fixed

- `local-only` requests, `allowNetwork: false`, and denied data classes now
  also block on-device strategies that declare `network: true`.
- A `NaN` or out-of-range confidence is rejected instead of crashing receipt
  creation.
- The receipt is created before a capability executes, and the capability
  receives the same deep-frozen arguments that were digested.
- Regex strategies without `extract` omit optional named groups that did not
  match instead of passing `undefined`.

### Added

- `Capability.validateArguments`.
- Strategy timeouts (`timeoutMs`, `strategyTimeoutMs`) and an `AbortSignal`
  passed to `resolve`.
- `onStrategyError` hook.
- `CapabilityExecutionError`, which carries the receipt.
- `digestKey` for HMAC-SHA-256 request and argument digests.
- `verifyReceiptChain(segment, { previousReceiptDigest })` for chain segments.
- `normalizeStrategy` export, `policy.autoApprovedEffects`, and
  `policy.confirmationTtlMs`.
- Tests for every policy, confirmation, validation, and receipt path; CI on
  Node 20.11, 22, and 24; a type check of `index.d.ts`; SHA-pinned actions with
  Dependabot updates.
