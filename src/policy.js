import { STRATEGY_KINDS } from "./constants.js";

const DEFAULT_THRESHOLDS = Object.freeze({
  deterministic: 0.99,
  "conventional-ml": 0.92,
  "local-small-model": 0.88,
  "cloud-llm": 0.82
});

// Effects that always require confirmation. A capability cannot opt out of
// these with `confirmation: "never"`.
const DEFAULT_CONFIRMATION_EFFECTS = Object.freeze([
  "external-communication",
  "financial",
  "physical-world"
]);

// Effects that may run without confirmation under `confirmation: "risk-based"`.
// Any other effect, including a missing or misspelled one, requires
// confirmation.
const DEFAULT_AUTO_APPROVED_EFFECTS = Object.freeze(["read-only", "device-state"]);

const DEFAULT_CLOUD_DENIED_DATA = Object.freeze([
  "biometric",
  "credential",
  "health"
]);

const DEFAULT_CONFIRMATION_TTL_MS = 5 * 60 * 1000;

function stringList(value, name, fallback) {
  if (value === undefined) {
    return Object.freeze([...fallback]);
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new TypeError(`Policy ${name} must be an array of strings.`);
  }
  return Object.freeze([...value]);
}

export function normalizePolicy(policy = {}) {
  if (policy === null || typeof policy !== "object") {
    throw new TypeError("Policy must be an object.");
  }

  const allowNetwork = policy.allowNetwork ?? true;
  if (typeof allowNetwork !== "boolean") {
    throw new TypeError("Policy allowNetwork must be a boolean.");
  }

  const maxCloudTokens = policy.maxCloudTokens ?? Number.POSITIVE_INFINITY;
  if (typeof maxCloudTokens !== "number" || Number.isNaN(maxCloudTokens) || maxCloudTokens < 0) {
    throw new TypeError("Policy maxCloudTokens must be a non-negative number.");
  }

  const overrides = policy.confidenceThresholds ?? {};
  for (const [kind, threshold] of Object.entries(overrides)) {
    if (!(kind in STRATEGY_KINDS)) {
      throw new TypeError(`Unknown strategy kind in confidenceThresholds: ${kind}`);
    }
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      throw new TypeError(`Confidence threshold for ${kind} must be between 0 and 1.`);
    }
  }

  const confirmationTtlMs = policy.confirmationTtlMs ?? DEFAULT_CONFIRMATION_TTL_MS;
  if (!Number.isFinite(confirmationTtlMs) || confirmationTtlMs <= 0) {
    throw new TypeError("Policy confirmationTtlMs must be a positive number.");
  }

  return Object.freeze({
    allowNetwork,
    maxCloudTokens,
    confidenceThresholds: Object.freeze({ ...DEFAULT_THRESHOLDS, ...overrides }),
    cloudDeniedDataClasses: stringList(
      policy.cloudDeniedDataClasses,
      "cloudDeniedDataClasses",
      DEFAULT_CLOUD_DENIED_DATA
    ),
    confirmationEffects: stringList(
      policy.confirmationEffects,
      "confirmationEffects",
      DEFAULT_CONFIRMATION_EFFECTS
    ),
    autoApprovedEffects: stringList(
      policy.autoApprovedEffects,
      "autoApprovedEffects",
      DEFAULT_AUTO_APPROVED_EFFECTS
    ),
    confirmationTtlMs
  });
}

/**
 * Decide whether a strategy may run for a request. Expects a strategy that
 * has passed `normalizeStrategy`, so cloud strategies always report
 * `network: true`. Off-device execution and network use are each treated as
 * possible disclosure.
 */
export function evaluateStrategy(policy, strategy, request) {
  const offDevice = strategy.execution !== "on-device";
  const mayDisclose = offDevice || strategy.network;

  if (mayDisclose && !policy.allowNetwork) {
    return { allowed: false, reason: "network-disabled" };
  }

  if (request.privacy === "local-only" && mayDisclose) {
    return { allowed: false, reason: "local-only-request" };
  }

  if (
    (offDevice || strategy.estimatedCloudTokens > 0) &&
    strategy.estimatedCloudTokens > policy.maxCloudTokens
  ) {
    return { allowed: false, reason: "cloud-token-budget-exceeded" };
  }

  const dataClasses = request.dataClasses ?? [];
  if (
    mayDisclose &&
    dataClasses.some((item) => policy.cloudDeniedDataClasses.includes(item))
  ) {
    return { allowed: false, reason: "data-class-blocked-from-cloud" };
  }

  return { allowed: true };
}

export function confidenceThreshold(policy, strategy) {
  return policy.confidenceThresholds[strategy.kind] ?? 1;
}

/**
 * Whether executing a capability needs user confirmation.
 *
 * - `always` always confirms.
 * - An effect listed in `confirmationEffects` always confirms; `never` cannot
 *   lower this floor.
 * - `never` otherwise skips confirmation.
 * - `risk-based` (the default) skips confirmation only for effects listed in
 *   `autoApprovedEffects`. A missing or unrecognised effect confirms.
 */
export function requiresConfirmation(policy, capability) {
  const mode = capability.confirmation ?? "risk-based";

  if (mode === "always") {
    return true;
  }

  if (
    capability.effect !== undefined &&
    policy.confirmationEffects.includes(capability.effect)
  ) {
    return true;
  }

  if (mode === "never") {
    return false;
  }

  return !policy.autoApprovedEffects.includes(capability.effect);
}
