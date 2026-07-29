# Threat model

## Protected properties

The reference is designed to preserve:

- local-only routing constraints;
- declared cloud-token ceilings;
- explicit escalation order;
- confirmation before high-impact effects;
- non-retention of raw utterances in decision receipts; and
- tamper evidence for stored receipts.

## Trusted boundary

The host application, capability implementations, and strategy adapters are
trusted. A malicious adapter can misreport whether it used a network or model.
A production implementation must enforce networking and model access at the
operating-system or process boundary rather than trusting metadata alone.

## Receipt non-claims

A SHA-256 receipt is a commitment, not an identity signature. It does not prove:

- which physical device produced it;
- which binary was running;
- that the declared strategy was actually used;
- that the capability completed in the external world; or
- that an input cannot be guessed from its digest.

Short, predictable requests such as “set a timer” can be dictionary-attacked.
Deployments that retain receipts should use a keyed digest or per-device salt
when input confidentiality against guessing is required.

## Stronger production attestation

A stronger design should:

1. sign each receipt digest with a hardware-backed device key;
2. bind the key to an approved application measurement;
3. enforce route network access outside the strategy process;
4. include a monotonic counter to prevent deletion or reordering;
5. anchor periodic chain heads to an independent timestamp service; and
6. separate execution success evidence from routing-decision evidence.

The repository-level GitHub attestation establishes build provenance for a
release archive. It does not attest a runtime device or an individual decision.
