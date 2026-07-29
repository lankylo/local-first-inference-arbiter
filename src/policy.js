const DEFAULT_THRESHOLDS = Object.freeze({
  deterministic: 0.99,
  "conventional-ml": 0.92,
  "local-small-model": 0.88,
  "cloud-llm": 0.82
});

const DEFAULT_CONFIRMATION_EFFECTS = Object.freeze([
  "external-communication",
  "financial",
  "physical-world"
]);

const DEFAULT_CLOUD_DENIED_DATA = Object.freeze([
  "biometric",
  "credential",
  "health"
]);

export function normalizePolicy(policy = {}) {
  return Object.freeze({
    allowNetwork: policy.allowNetwork ?? true,
    maxCloudTokens: policy.maxCloudTokens ?? Number.POSITIVE_INFINITY,
    confidenceThresholds: Object.freeze({
      ...DEFAULT_THRESHOLDS,
      ...(policy.confidenceThresholds ?? {})
    }),
    cloudDeniedDataClasses: Object.freeze([
      ...(policy.cloudDeniedDataClasses ?? DEFAULT_CLOUD_DENIED_DATA)
    ]),
    confirmationEffects: Object.freeze([
      ...(policy.confirmationEffects ?? DEFAULT_CONFIRMATION_EFFECTS)
    ])
  });
}

export function evaluateStrategy(policy, strategy, request) {
  if (strategy.network && !policy.allowNetwork) {
    return { allowed: false, reason: "network-disabled" };
  }

  if (request.privacy === "local-only" && strategy.execution !== "on-device") {
    return { allowed: false, reason: "local-only-request" };
  }

  if (
    strategy.kind === "cloud-llm" &&
    strategy.estimatedCloudTokens > policy.maxCloudTokens
  ) {
    return { allowed: false, reason: "cloud-token-budget-exceeded" };
  }

  const dataClasses = request.dataClasses ?? [];
  if (
    strategy.execution !== "on-device" &&
    dataClasses.some((item) => policy.cloudDeniedDataClasses.includes(item))
  ) {
    return { allowed: false, reason: "data-class-blocked-from-cloud" };
  }

  return { allowed: true };
}

export function confidenceThreshold(policy, strategy) {
  return policy.confidenceThresholds[strategy.kind] ?? 1;
}

export function requiresConfirmation(policy, capability, context) {
  if (capability.confirmation === "never") {
    return false;
  }

  if (capability.confirmation === "always") {
    return !context.confirmed;
  }

  return (
    policy.confirmationEffects.includes(capability.effect) && !context.confirmed
  );
}
