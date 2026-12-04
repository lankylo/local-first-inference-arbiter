# Architecture

## Design proposition

Natural-language access does not imply generative execution. The arbiter keeps
the conversational input surface separate from the execution path.

```text
request
  │
  ├─ privacy and budget constraints
  │
  ▼
deterministic grammar ── accepted ──► capability registry ──► execution
  │ abstain
  ▼
conventional local ML ── accepted ──► capability registry ──► execution
  │ abstain / low confidence
  ▼
small local model ────── accepted ──► capability registry ──► execution
  │ abstain / low confidence
  ▼
cloud LLM ────────────── accepted ──► confirmation gate ───► execution
```

Every route may abstain. A candidate below its route-specific confidence
threshold is rejected and the request moves to the next eligible route.

## Components

### Capability registry

A capability describes an operation that ordinary code can execute. It includes
an identifier, effect classification, confirmation policy, and execution
function. The model never executes arbitrary code; it can only nominate a
registered capability and structured arguments.

### Strategies

Strategies translate an input into a capability candidate. Four classes are
ordered by increasing cost and exposure:

1. `deterministic`
2. `conventional-ml`
3. `local-small-model`
4. `cloud-llm`

The ranking is controlled by the package rather than caller array order.

### Policy gate

Policy is evaluated before a strategy runs. This makes privacy and budget
constraints preventive rather than advisory. A route can be skipped because:

- networking is disabled and the route runs in the cloud or uses the network;
- the request is marked local-only and the route runs in the cloud or uses the
  network;
- its estimated cloud tokens exceed budget; or
- the request contains a data class denied from cloud processing and the route
  runs in the cloud or uses the network.

Strategy declarations are validated before any request runs. Each kind has one
permitted execution location, and cloud routes always count as networked, so a
route cannot be ranked or treated as local while running remotely.

### Candidate validation

A candidate must name a registered capability, carry a finite confidence from 0
to 1 that meets the route threshold, and supply JSON-compatible arguments that
pass the capability's optional `validateArguments`. The accepted arguments are
deep-frozen; the same object is digested into the receipt and passed to the
capability.

### Effect confirmation

The selected capability is checked separately from intent confidence. By
default, external communication, financial, and physical-world effects require
confirmation, and a capability cannot opt out of them. Effects that are missing
or not listed in `autoApprovedEffects` also require confirmation. A confident
intent is not equivalent to authority to act.

Approval is a single-use token bound to the capability and an arguments digest.
It does not carry over to a different action chosen on a later run.

### Decision receipt

The receipt is a privacy-minimised audit record. It can demonstrate what the
arbiter claims to have selected and whether that record was changed later. A
`previousReceiptDigest` creates an append-only hash chain.

For production-grade device attestation, sign `receiptDigest` with a
hardware-backed key and bind that key to the trusted application build.

## Failure semantics

- `selected`: a capability passed policy and confidence checks.
- `confirmation-required`: a capability was selected but execution was withheld.
- `policy-blocked`: at least one possible route was forbidden by policy.
- `unresolved`: all eligible routes abstained, failed, timed out, or were
  rejected.

Strategy failures do not automatically remove privacy constraints or jump to an
otherwise forbidden cloud route.

An optional `classifyData` hook runs on the device before routing and can only
add data classes. If it fails, every route that could disclose the request is
skipped with reason `data-classification-failed`.

The decision receipt is created before a capability executes. If execution
throws, `CapabilityExecutionError` carries that receipt, so a side effect is
never left without a record of the decision behind it.

## Deliberate omissions

This reference does not bundle:

- speech recognition;
- a model or model runtime;
- operating-system device adapters;
- persistence;
- networking;
- calibration datasets;
- a user interface; or
- a hardware-key implementation.

Those are integration concerns around the arbiter, not reasons to make an LLM
the default route.
