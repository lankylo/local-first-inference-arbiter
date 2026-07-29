import {
  confidenceThreshold,
  evaluateStrategy,
  normalizePolicy,
  requiresConfirmation
} from "./policy.js";
import { createDecisionReceipt } from "./receipt.js";

const KIND_RANK = Object.freeze({
  deterministic: 0,
  "conventional-ml": 1,
  "local-small-model": 2,
  "cloud-llm": 3
});

function validateRequest(request) {
  if (!request || typeof request.input !== "string" || request.input.trim() === "") {
    throw new TypeError("A request requires a non-empty string input.");
  }
}

function validateStrategy(strategy) {
  if (
    !strategy?.id ||
    !(strategy.kind in KIND_RANK) ||
    (strategy.execution !== "on-device" && strategy.execution !== "cloud") ||
    typeof strategy.resolve !== "function"
  ) {
    throw new TypeError(
      "Each strategy requires an id, supported kind, execution location, and resolve function."
    );
  }

  if (
    strategy.kind === "cloud-llm" &&
    !Number.isFinite(strategy.estimatedCloudTokens)
  ) {
    throw new TypeError("Cloud strategies require an estimatedCloudTokens value.");
  }
}

function estimatedCost(strategy) {
  return {
    cloudTokens: strategy.estimatedCloudTokens ?? 0,
    energy: strategy.estimatedEnergy ?? "unknown",
    network: Boolean(strategy.network)
  };
}

export class InferenceArbiter {
  constructor({ capabilities, strategies, policy, clock, idFactory } = {}) {
    if (!Array.isArray(capabilities) || capabilities.length === 0) {
      throw new TypeError("At least one capability is required.");
    }

    if (!Array.isArray(strategies) || strategies.length === 0) {
      throw new TypeError("At least one strategy is required.");
    }

    this.capabilities = new Map();
    for (const capability of capabilities) {
      if (!capability?.id || typeof capability.execute !== "function") {
        throw new TypeError("Each capability requires an id and execute function.");
      }
      if (this.capabilities.has(capability.id)) {
        throw new TypeError(`Duplicate capability id: ${capability.id}`);
      }
      this.capabilities.set(capability.id, Object.freeze({ ...capability }));
    }

    for (const strategy of strategies) {
      validateStrategy(strategy);
    }

    this.strategies = [...strategies].sort(
      (left, right) => KIND_RANK[left.kind] - KIND_RANK[right.kind]
    );
    this.policy = normalizePolicy(policy);
    this.clock = clock ?? (() => new Date().toISOString());
    this.idFactory = idFactory;
  }

  async run(request, options = {}) {
    validateRequest(request);

    const mode = options.mode ?? "decide";
    if (mode !== "decide" && mode !== "execute") {
      throw new TypeError("Mode must be 'decide' or 'execute'.");
    }

    const context = options.context ?? {};
    const trace = [];

    for (const strategy of this.strategies) {
      const eligibility = evaluateStrategy(this.policy, strategy, request);
      if (!eligibility.allowed) {
        trace.push({
          strategyId: strategy.id,
          status: "skipped",
          reason: eligibility.reason
        });
        continue;
      }

      let candidate;
      try {
        candidate = await strategy.resolve({
          request,
          context,
          capabilities: [...this.capabilities.values()].map(
            ({ execute: _execute, ...metadata }) => metadata
          )
        });
      } catch (error) {
        trace.push({
          strategyId: strategy.id,
          status: "failed",
          // Adapter errors can contain user input. Keep receipts content-free.
          reason: "strategy-failed"
        });
        continue;
      }

      if (!candidate) {
        trace.push({ strategyId: strategy.id, status: "abstained" });
        continue;
      }

      const capability = this.capabilities.get(candidate.capabilityId);
      if (!capability) {
        trace.push({
          strategyId: strategy.id,
          status: "rejected",
          reason: "unknown-capability"
        });
        continue;
      }

      const threshold = confidenceThreshold(this.policy, strategy);
      if (
        typeof candidate.confidence !== "number" ||
        candidate.confidence < threshold
      ) {
        trace.push({
          strategyId: strategy.id,
          status: "rejected",
          reason: "confidence-below-threshold"
        });
        continue;
      }

      trace.push({ strategyId: strategy.id, status: "selected" });
      const decision = {
        strategyId: strategy.id,
        strategyKind: strategy.kind,
        capabilityId: capability.id,
        confidence: candidate.confidence,
        arguments: candidate.arguments ?? {},
        estimatedCost: estimatedCost(strategy)
      };

      const confirmationRequired = requiresConfirmation(
        this.policy,
        capability,
        context
      );
      const outcome = confirmationRequired ? "confirmation-required" : "selected";
      let execution = null;

      if (mode === "execute" && !confirmationRequired) {
        execution = await capability.execute(decision.arguments, context);
      }

      return this.#result({
        request,
        outcome,
        decision,
        execution,
        trace,
        previousReceiptDigest: options.previousReceiptDigest
      });
    }

    const hadPolicySkip = trace.some((item) => item.status === "skipped");
    return this.#result({
      request,
      outcome: hadPolicySkip ? "policy-blocked" : "unresolved",
      decision: null,
      execution: null,
      trace,
      previousReceiptDigest: options.previousReceiptDigest
    });
  }

  #result({
    request,
    outcome,
    decision,
    execution,
    trace,
    previousReceiptDigest
  }) {
    const timestamp = this.clock();
    const receipt = createDecisionReceipt({
      request,
      outcome,
      decision,
      trace,
      previousReceiptDigest: previousReceiptDigest ?? null,
      timestamp,
      ...(this.idFactory ? { eventId: this.idFactory() } : {})
    });

    return Object.freeze({
      outcome,
      decision,
      execution,
      trace: Object.freeze(trace.map((item) => Object.freeze({ ...item }))),
      receipt
    });
  }
}

export function createInferenceArbiter(options) {
  return new InferenceArbiter(options);
}
