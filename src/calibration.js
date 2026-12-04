import {
  freezeArguments,
  resolveStrategy,
  StrategyTimeoutError,
  validateRequest
} from "./arbiter.js";
import { canonicalize } from "./canonical.js";
import { confidenceThreshold, evaluateStrategy, normalizePolicy } from "./policy.js";
import { normalizeStrategy } from "./strategies.js";

const DEFAULT_TARGET_PRECISION = 0.95;

// Two-sided 95% normal quantile.
const Z_95 = 1.959963984540054;

/**
 * Lower bound of the Wilson score interval for a proportion. Small samples get
 * a low bound, so a threshold is not recommended on the strength of a handful
 * of lucky answers.
 */
export function wilsonLowerBound(successes, trials, z = Z_95) {
  if (trials === 0) {
    return null;
  }
  const p = successes / trials;
  const z2 = z * z;
  const centre = p + z2 / (2 * trials);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return Math.max(0, (centre - margin) / (1 + z2 / trials));
}

function normalizeCapabilities(capabilities) {
  if (capabilities === undefined) {
    return null;
  }
  if (!Array.isArray(capabilities)) {
    throw new TypeError("calibrate options.capabilities must be an array.");
  }
  const byId = new Map();
  for (const capability of capabilities) {
    if (!capability || typeof capability.id !== "string" || capability.id === "") {
      throw new TypeError("Each capability requires a non-empty string id.");
    }
    if (byId.has(capability.id)) {
      throw new TypeError(`Duplicate capability id: ${capability.id}`);
    }
    if (
      capability.validateArguments !== undefined &&
      typeof capability.validateArguments !== "function"
    ) {
      throw new TypeError(`Capability ${capability.id} validateArguments must be a function.`);
    }
    byId.set(capability.id, capability);
  }
  return byId;
}

function normalizeExample(example, index) {
  if (!example || typeof example !== "object") {
    throw new TypeError(`Example ${index} must be an object.`);
  }

  try {
    validateRequest(example.request);
  } catch (error) {
    throw new TypeError(`Example ${index}: ${error.message}`);
  }

  const { expected } = example;
  if (expected === null) {
    return { request: example.request, expected: null };
  }
  if (!expected || typeof expected.capabilityId !== "string" || expected.capabilityId === "") {
    throw new TypeError(
      `Example ${index} expected must be { capabilityId, arguments? }, or null when no ` +
        "capability should handle the request."
    );
  }

  let argumentsKey;
  if (expected.arguments !== undefined) {
    try {
      argumentsKey = canonicalize(freezeArguments(expected.arguments));
    } catch {
      throw new TypeError(`Example ${index} expected.arguments must be a JSON-compatible object.`);
    }
  }

  return {
    request: example.request,
    expected: { capabilityId: expected.capabilityId, argumentsKey }
  };
}

function normalizeThresholds(thresholds) {
  if (thresholds === undefined) {
    return undefined;
  }
  if (
    !Array.isArray(thresholds) ||
    thresholds.length === 0 ||
    thresholds.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
  ) {
    throw new TypeError("calibrate options.thresholds must be numbers between 0 and 1.");
  }
  return [...new Set(thresholds)].sort((left, right) => left - right);
}

/**
 * Ask one strategy about one example and classify the answer with the same
 * rules the arbiter uses to accept or reject a candidate.
 */
async function observe(implementation, metadata, example, settings) {
  const eligibility = evaluateStrategy(settings.policy, metadata, example.request);
  if (!eligibility.allowed) {
    // The arbiter would never send this request to this strategy, so neither
    // does calibration. This keeps local-only examples on the device.
    return { status: "skipped" };
  }

  let candidate;
  try {
    candidate = await resolveStrategy(
      implementation,
      {
        request: example.request,
        context: settings.context,
        capabilities: settings.capabilityMetadata
      },
      metadata.timeoutMs ?? settings.timeoutMs
    );
  } catch (error) {
    if (settings.onStrategyError) {
      try {
        settings.onStrategyError(error, { strategyId: metadata.id, kind: metadata.kind });
      } catch {
        // A logging hook must not change the result.
      }
    }
    return {
      status: "failed",
      reason: error instanceof StrategyTimeoutError ? "strategy-timeout" : "strategy-failed"
    };
  }

  if (!candidate) {
    return { status: "abstained" };
  }

  const capability = settings.capabilities?.get(candidate.capabilityId);
  if (settings.capabilities && !capability) {
    return { status: "rejected", reason: "unknown-capability" };
  }

  const { confidence } = candidate;
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { status: "rejected", reason: "invalid-confidence" };
  }

  let arguments_;
  try {
    arguments_ = freezeArguments(candidate.arguments);
    if (capability?.validateArguments && capability.validateArguments(arguments_) !== true) {
      throw new TypeError("Arguments failed capability validation.");
    }
  } catch {
    return { status: "rejected", reason: "invalid-arguments" };
  }

  const { expected } = example;
  const correct =
    expected !== null &&
    candidate.capabilityId === expected.capabilityId &&
    (expected.argumentsKey === undefined || canonicalize(arguments_) === expected.argumentsKey);

  return { status: "answered", confidence, correct };
}

function row(observations, threshold) {
  let answered = 0;
  let correct = 0;
  for (const observation of observations) {
    if (observation.status === "answered" && observation.confidence >= threshold) {
      answered += 1;
      if (observation.correct) {
        correct += 1;
      }
    }
  }
  return Object.freeze({
    threshold,
    answered,
    correct,
    incorrect: answered - correct,
    coverage: observations.length === 0 ? 0 : answered / observations.length,
    precision: answered === 0 ? null : correct / answered,
    precisionLowerBound: wilsonLowerBound(correct, answered)
  });
}

function countStatuses(observations) {
  const counts = { answered: 0, abstained: 0, rejected: 0, failed: 0, skipped: 0 };
  for (const { status } of observations) {
    counts[status] += 1;
  }
  return counts;
}

/**
 * Measure how each strategy performs on labelled examples, and suggest the
 * lowest confidence threshold whose precision is reliably at least
 * `targetPrecision`.
 *
 * Every strategy is asked about every example it is allowed to see under the
 * policy, independently of the others. In the arbiter a strategy only sees
 * requests that earlier strategies did not take, so treat the results as a
 * starting point and confirm them with `summarizeReceipts` on real traffic.
 */
export async function calibrate(examples, strategies, options = {}) {
  if (!Array.isArray(examples) || examples.length === 0) {
    throw new TypeError("calibrate requires a non-empty array of examples.");
  }
  if (!Array.isArray(strategies) || strategies.length === 0) {
    throw new TypeError("calibrate requires a non-empty array of strategies.");
  }
  if (options === null || typeof options !== "object") {
    throw new TypeError("calibrate options must be an object.");
  }

  const targetPrecision = options.targetPrecision ?? DEFAULT_TARGET_PRECISION;
  if (!Number.isFinite(targetPrecision) || targetPrecision <= 0 || targetPrecision > 1) {
    throw new TypeError("calibrate options.targetPrecision must be greater than 0 and at most 1.");
  }

  const context = options.context ?? {};
  if (typeof context !== "object" || context === null) {
    throw new TypeError("calibrate options.context must be an object.");
  }

  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    throw new TypeError("calibrate options.timeoutMs must be a positive number.");
  }
  if (options.onStrategyError !== undefined && typeof options.onStrategyError !== "function") {
    throw new TypeError("calibrate options.onStrategyError must be a function.");
  }

  const normalizedExamples = examples.map(normalizeExample);
  const capabilities = normalizeCapabilities(options.capabilities);
  const thresholds = normalizeThresholds(options.thresholds);
  const settings = {
    policy: normalizePolicy(options.policy),
    context,
    capabilities,
    capabilityMetadata: capabilities
      ? [...capabilities.values()].map(({ id, description, effect, confirmation }) => ({
          id,
          description,
          effect,
          confirmation
        }))
      : [],
    timeoutMs: options.timeoutMs,
    onStrategyError: options.onStrategyError
  };

  const strategyIds = new Set();
  const prepared = strategies.map((strategy) => {
    const metadata = normalizeStrategy(strategy);
    if (strategyIds.has(metadata.id)) {
      throw new TypeError(`Duplicate strategy id: ${metadata.id}`);
    }
    strategyIds.add(metadata.id);
    return { metadata, implementation: strategy };
  });

  const results = [];
  // Strategies and examples run one at a time: local models are often not
  // safe to call concurrently, and the order of calls stays predictable.
  for (const { metadata, implementation } of prepared) {
    const observations = [];
    for (const example of normalizedExamples) {
      observations.push(await observe(implementation, metadata, example, settings));
    }

    const currentThreshold = confidenceThreshold(settings.policy, metadata);
    const cutPoints =
      thresholds ??
      [
        ...new Set([
          currentThreshold,
          ...observations
            .filter((observation) => observation.status === "answered")
            .map((observation) => observation.confidence)
        ])
      ].sort((left, right) => left - right);

    const curve = cutPoints.map((threshold) => row(observations, threshold));
    const recommended =
      curve.find(
        (entry) =>
          entry.precisionLowerBound !== null && entry.precisionLowerBound >= targetPrecision
      ) ?? null;

    results.push(
      Object.freeze({
        strategyId: metadata.id,
        kind: metadata.kind,
        ...countStatuses(observations),
        currentThreshold,
        current: row(observations, currentThreshold),
        recommendedThreshold: recommended ? recommended.threshold : null,
        recommended,
        curve: Object.freeze(curve)
      })
    );
  }

  return Object.freeze({
    examples: normalizedExamples.length,
    targetPrecision,
    strategies: Object.freeze(results)
  });
}
