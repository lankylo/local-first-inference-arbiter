import { randomUUID } from "node:crypto";

import { canonicalize, deepFreeze } from "./canonical.js";
import { CONFIRMATION_MODES, MODALITIES, PRIVACY_MODES } from "./constants.js";
import {
  confidenceThreshold,
  evaluateStrategy,
  normalizePolicy,
  requiresConfirmation
} from "./policy.js";
import { assertDigestKey, createDecisionReceipt, digestValue } from "./receipt.js";
import { normalizeStrategy } from "./strategies.js";

// Upper bound on outstanding confirmation tokens held in memory.
const MAX_PENDING_CONFIRMATIONS = 256;

/**
 * Thrown when a selected capability's execute function fails. The receipt for
 * the decision is created before execution, so it is attached here.
 */
export class CapabilityExecutionError extends Error {
  constructor({ cause, decision, receipt }) {
    super(`Capability ${decision.capabilityId} failed during execution.`, { cause });
    this.name = "CapabilityExecutionError";
    this.decision = decision;
    this.receipt = receipt;
  }
}

export class StrategyTimeoutError extends Error {
  constructor(strategyId, timeoutMs) {
    super(`Strategy ${strategyId} did not resolve within ${timeoutMs} ms.`);
    this.name = "StrategyTimeoutError";
  }
}

export function validateRequest(request) {
  if (!request || typeof request.input !== "string" || request.input.trim() === "") {
    throw new TypeError("A request requires a non-empty string input.");
  }

  // Fail closed: an unknown privacy mode (for example "local_only") must not
  // silently fall back to "standard".
  if (request.privacy !== undefined && !PRIVACY_MODES.includes(request.privacy)) {
    throw new TypeError(`Request privacy must be one of: ${PRIVACY_MODES.join(", ")}.`);
  }

  if (request.modality !== undefined && !MODALITIES.includes(request.modality)) {
    throw new TypeError(`Request modality must be one of: ${MODALITIES.join(", ")}.`);
  }

  if (
    request.dataClasses !== undefined &&
    (!Array.isArray(request.dataClasses) ||
      request.dataClasses.some((item) => typeof item !== "string"))
  ) {
    throw new TypeError("Request dataClasses must be an array of strings.");
  }
}

function validateCapability(capability) {
  if (!capability || typeof capability.id !== "string" || capability.id === "") {
    throw new TypeError("Each capability requires a non-empty string id.");
  }
  if (typeof capability.execute !== "function") {
    throw new TypeError(`Capability ${capability.id} requires an execute function.`);
  }
  if (
    capability.confirmation !== undefined &&
    !CONFIRMATION_MODES.includes(capability.confirmation)
  ) {
    throw new TypeError(
      `Capability ${capability.id} confirmation must be one of: ${CONFIRMATION_MODES.join(", ")}.`
    );
  }
  if (capability.effect !== undefined && typeof capability.effect !== "string") {
    throw new TypeError(`Capability ${capability.id} effect must be a string.`);
  }
  if (
    capability.validateArguments !== undefined &&
    typeof capability.validateArguments !== "function"
  ) {
    throw new TypeError(`Capability ${capability.id} validateArguments must be a function.`);
  }
}

function estimatedCost(strategy) {
  return {
    cloudTokens: strategy.estimatedCloudTokens,
    energy: strategy.estimatedEnergy,
    network: strategy.network
  };
}

/**
 * Copy candidate arguments into a frozen, JSON-only value. The copy is exactly
 * what is hashed into the receipt and what the capability receives, so a
 * capability cannot change the arguments after they are recorded.
 */
export function freezeArguments(arguments_) {
  const value = arguments_ ?? {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Candidate arguments must be an object.");
  }
  return deepFreeze(JSON.parse(canonicalize(value)));
}

export async function resolveStrategy(strategy, input, timeoutMs) {
  const controller = new AbortController();
  const call = Promise.resolve().then(() =>
    strategy.resolve({ ...input, signal: controller.signal })
  );

  if (timeoutMs === undefined) {
    return call;
  }

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new StrategyTimeoutError(strategy.id, timeoutMs));
    }, timeoutMs);
  });

  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
    // A strategy that settles after its timeout is ignored.
    call.catch(() => {});
  }
}

/**
 * Validate the head an arbiter resumes its receipt chain from: the last
 * stored receipt, or a { sequence, receiptDigest } pair saved from
 * `receiptChainHead`.
 */
function normalizeChainHead(head) {
  if (head === undefined || head === null) {
    return null;
  }
  if (
    typeof head !== "object" ||
    !Number.isSafeInteger(head.sequence) ||
    head.sequence < 1 ||
    typeof head.receiptDigest !== "string" ||
    !head.receiptDigest.startsWith("sha256:")
  ) {
    throw new TypeError(
      "receiptChain.head must have a positive integer sequence and a sha256: receiptDigest."
    );
  }
  return Object.freeze({ sequence: head.sequence, receiptDigest: head.receiptDigest });
}

export class InferenceArbiter {
  #pendingConfirmations = new Map();
  #digestKey;
  // { sequence, receiptDigest } of the last receipt, when receiptChain is on.
  #chainHead = null;
  #chained = false;

  constructor({
    capabilities,
    strategies,
    policy,
    clock,
    idFactory,
    digestKey,
    strategyTimeoutMs,
    onStrategyError,
    classifyData,
    receiptChain
  } = {}) {
    if (!Array.isArray(capabilities) || capabilities.length === 0) {
      throw new TypeError("At least one capability is required.");
    }

    if (!Array.isArray(strategies) || strategies.length === 0) {
      throw new TypeError("At least one strategy is required.");
    }

    this.capabilities = new Map();
    for (const capability of capabilities) {
      validateCapability(capability);
      if (this.capabilities.has(capability.id)) {
        throw new TypeError(`Duplicate capability id: ${capability.id}`);
      }
      this.capabilities.set(capability.id, Object.freeze({ ...capability }));
    }

    const strategyIds = new Set();
    // Keep the caller's object for resolve() so `this` inside it still works.
    this.strategies = strategies
      .map((strategy) => {
        const metadata = normalizeStrategy(strategy);
        if (strategyIds.has(metadata.id)) {
          throw new TypeError(`Duplicate strategy id: ${metadata.id}`);
        }
        strategyIds.add(metadata.id);
        return { metadata, implementation: strategy };
      })
      .sort((left, right) => left.metadata.rank - right.metadata.rank);

    if (
      strategyTimeoutMs !== undefined &&
      (!Number.isFinite(strategyTimeoutMs) || strategyTimeoutMs <= 0)
    ) {
      throw new TypeError("strategyTimeoutMs must be a positive number.");
    }
    if (onStrategyError !== undefined && typeof onStrategyError !== "function") {
      throw new TypeError("onStrategyError must be a function.");
    }
    if (classifyData !== undefined && typeof classifyData !== "function") {
      throw new TypeError("classifyData must be a function.");
    }
    assertDigestKey(digestKey);

    this.policy = normalizePolicy(policy);
    this.clock = clock ?? (() => new Date().toISOString());
    this.idFactory = idFactory;
    this.strategyTimeoutMs = strategyTimeoutMs;
    this.onStrategyError = onStrategyError;
    this.classifyData = classifyData;
    this.#digestKey = digestKey;

    if (receiptChain !== undefined && receiptChain !== false) {
      this.#chained = true;
      if (receiptChain !== true) {
        this.#chainHead = normalizeChainHead(receiptChain?.head);
      }
    }
  }

  /**
   * The sequence number and digest of the last receipt this arbiter issued,
   * or of the head it resumed from. Null when receiptChain is off or no
   * receipt exists yet. Store it apart from the receipts and pass it to
   * verifyReceiptChain as `head` to detect receipts deleted from the end.
   */
  get receiptChainHead() {
    return this.#chainHead;
  }

  async run(request, options = {}) {
    validateRequest(request);

    const mode = options.mode ?? "decide";
    if (mode !== "decide" && mode !== "execute") {
      throw new TypeError("Mode must be 'decide' or 'execute'.");
    }

    const context = options.context ?? {};
    if (typeof context !== "object" || context === null) {
      throw new TypeError("options.context must be an object.");
    }
    if ("confirmed" in context) {
      throw new TypeError(
        "context.confirmed is no longer supported. Pass the confirmationToken from a " +
          "'confirmation-required' result as options.confirmationToken."
      );
    }

    if (this.#chained && options.previousReceiptDigest !== undefined) {
      throw new TypeError(
        "options.previousReceiptDigest cannot be used with receiptChain; the arbiter links " +
          "receipts itself."
      );
    }

    const now = Date.parse(this.clock());
    this.#prunePendingConfirmations(now);

    // A presented token is single-use whether or not it matches.
    const presented =
      mode === "execute" && options.confirmationToken !== undefined
        ? this.#takePendingConfirmation(options.confirmationToken)
        : null;

    // Detected data classes are added before routing and never removed.
    const classification = await this.#classifyRequest(request, context);
    const routedRequest = Object.freeze({
      ...request,
      dataClasses: Object.freeze([...classification.dataClasses])
    });

    const trace = [];
    const capabilityMetadata = [...this.capabilities.values()].map(
      ({ id, description, effect, confirmation }) => ({
        id,
        description,
        effect,
        confirmation
      })
    );

    for (const { metadata: strategy, implementation } of this.strategies) {
      let eligibility = evaluateStrategy(this.policy, strategy, routedRequest);
      if (
        eligibility.allowed &&
        classification.status === "failed" &&
        (strategy.execution !== "on-device" || strategy.network)
      ) {
        // Fail closed: without a classification, nothing may leave the device.
        eligibility = { allowed: false, reason: "data-classification-failed" };
      }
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
        candidate = await resolveStrategy(
          implementation,
          { request: routedRequest, context, capabilities: capabilityMetadata },
          strategy.timeoutMs ?? this.strategyTimeoutMs
        );
      } catch (error) {
        this.#reportStrategyError(error, strategy);
        trace.push({
          strategyId: strategy.id,
          status: "failed",
          // Adapter errors can contain user input. Keep receipts content-free.
          reason:
            error instanceof StrategyTimeoutError ? "strategy-timeout" : "strategy-failed"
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

      const { confidence } = candidate;
      if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        trace.push({
          strategyId: strategy.id,
          status: "rejected",
          reason: "invalid-confidence"
        });
        continue;
      }

      if (confidence < confidenceThreshold(this.policy, strategy)) {
        trace.push({
          strategyId: strategy.id,
          status: "rejected",
          reason: "confidence-below-threshold"
        });
        continue;
      }

      let arguments_;
      try {
        arguments_ = freezeArguments(candidate.arguments);
        if (
          capability.validateArguments &&
          capability.validateArguments(arguments_) !== true
        ) {
          throw new TypeError("Arguments failed capability validation.");
        }
      } catch {
        trace.push({
          strategyId: strategy.id,
          status: "rejected",
          reason: "invalid-arguments"
        });
        continue;
      }

      trace.push({ strategyId: strategy.id, status: "selected" });
      const decision = Object.freeze({
        strategyId: strategy.id,
        strategyKind: strategy.kind,
        capabilityId: capability.id,
        confidence,
        arguments: arguments_,
        estimatedCost: Object.freeze(estimatedCost(strategy))
      });
      const argumentsDigest = digestValue(arguments_, this.#digestKey);

      let confirmation = "not-required";
      let confirmationToken = null;
      if (requiresConfirmation(this.policy, capability)) {
        const matches =
          presented !== null &&
          presented.capabilityId === capability.id &&
          presented.argumentsDigest === argumentsDigest;

        if (matches) {
          confirmation = "confirmed";
        } else {
          confirmation = "required";
          confirmationToken = this.#issueConfirmation(
            capability.id,
            argumentsDigest,
            now
          );
        }
      }

      const outcome = confirmation === "required" ? "confirmation-required" : "selected";

      // Record the decision before anything happens in the world.
      const receipt = this.#receipt({
        request: routedRequest,
        classification,
        outcome,
        decision,
        trace,
        confirmation,
        previousReceiptDigest: options.previousReceiptDigest
      });

      let execution = null;
      if (mode === "execute" && outcome === "selected") {
        try {
          execution = await capability.execute(arguments_, context);
        } catch (error) {
          throw new CapabilityExecutionError({ cause: error, decision, receipt });
        }
      }

      return this.#result({
        outcome,
        decision,
        execution,
        trace,
        receipt,
        confirmationToken
      });
    }

    const hadPolicySkip = trace.some((item) => item.status === "skipped");
    const outcome = hadPolicySkip ? "policy-blocked" : "unresolved";
    return this.#result({
      outcome,
      decision: null,
      execution: null,
      trace,
      receipt: this.#receipt({
        request: routedRequest,
        classification,
        outcome,
        decision: null,
        trace,
        previousReceiptDigest: options.previousReceiptDigest
      }),
      confirmationToken: null
    });
  }

  /**
   * Run the optional on-device data classifier. Its result is added to the
   * declared data classes and can never remove one. If it fails, times out,
   * or returns anything but an array of strings, the status is "failed" and
   * every route that could disclose the request is skipped.
   */
  async #classifyRequest(request, context) {
    const declared = [...new Set(request.dataClasses ?? [])];
    if (!this.classifyData) {
      return { status: "not-configured", dataClasses: declared, detected: [] };
    }

    let detected;
    try {
      const classify = this.classifyData;
      detected = await resolveStrategy(
        { id: "classifyData", resolve: (input) => classify(input) },
        { request, context },
        this.strategyTimeoutMs
      );
      if (!Array.isArray(detected) || detected.some((item) => typeof item !== "string")) {
        throw new TypeError("classifyData must return an array of strings.");
      }
    } catch (error) {
      this.#reportStrategyError(error, { id: "classifyData", kind: "data-classifier" });
      return { status: "failed", dataClasses: declared, detected: [] };
    }

    const added = [...new Set(detected)].filter((item) => !declared.includes(item));
    return {
      status: "completed",
      dataClasses: [...declared, ...added],
      detected: added
    };
  }

  #reportStrategyError(error, strategy) {
    if (!this.onStrategyError) {
      return;
    }
    try {
      this.onStrategyError(error, { strategyId: strategy.id, kind: strategy.kind });
    } catch {
      // A logging hook must not change routing.
    }
  }

  #issueConfirmation(capabilityId, argumentsDigest, now) {
    while (this.#pendingConfirmations.size >= MAX_PENDING_CONFIRMATIONS) {
      const oldest = this.#pendingConfirmations.keys().next().value;
      this.#pendingConfirmations.delete(oldest);
    }
    const token = randomUUID();
    this.#pendingConfirmations.set(token, {
      capabilityId,
      argumentsDigest,
      expiresAt: now + this.policy.confirmationTtlMs
    });
    return token;
  }

  #takePendingConfirmation(token) {
    const pending = this.#pendingConfirmations.get(token) ?? null;
    this.#pendingConfirmations.delete(token);
    return pending;
  }

  #prunePendingConfirmations(now) {
    for (const [token, pending] of this.#pendingConfirmations) {
      // An unreadable clock (NaN) expires every token.
      if (!(now < pending.expiresAt)) {
        this.#pendingConfirmations.delete(token);
      }
    }
  }

  #receipt({
    request,
    classification,
    outcome,
    decision,
    trace,
    confirmation,
    previousReceiptDigest
  }) {
    // Receipt creation is synchronous, so concurrent runs still get distinct,
    // consecutive sequence numbers in the order their receipts were made.
    const head = this.#chainHead;
    const receipt = createDecisionReceipt({
      request,
      detectedDataClasses: classification.detected,
      dataClassification: classification.status,
      outcome,
      decision,
      trace,
      confirmation,
      previousReceiptDigest: this.#chained
        ? (head?.receiptDigest ?? null)
        : (previousReceiptDigest ?? null),
      sequence: this.#chained ? (head ? head.sequence + 1 : 1) : null,
      timestamp: this.clock(),
      digestKey: this.#digestKey,
      ...(this.idFactory ? { eventId: this.idFactory() } : {})
    });
    if (this.#chained) {
      this.#chainHead = Object.freeze({
        sequence: receipt.sequence,
        receiptDigest: receipt.receiptDigest
      });
    }
    return receipt;
  }

  #result({ outcome, decision, execution, trace, receipt, confirmationToken }) {
    return Object.freeze({
      outcome,
      decision,
      execution,
      trace: Object.freeze(trace.map((item) => Object.freeze({ ...item }))),
      receipt,
      confirmationToken
    });
  }
}

export function createInferenceArbiter(options) {
  return new InferenceArbiter(options);
}
