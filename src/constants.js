/**
 * Strategy kinds, in escalation order. Each kind has exactly one permitted
 * execution location so that a strategy cannot be ranked as cheap local code
 * while actually running in the cloud.
 */
export const STRATEGY_KINDS = Object.freeze({
  deterministic: Object.freeze({ rank: 0, execution: "on-device" }),
  "conventional-ml": Object.freeze({ rank: 1, execution: "on-device" }),
  "local-small-model": Object.freeze({ rank: 2, execution: "on-device" }),
  "cloud-llm": Object.freeze({ rank: 3, execution: "cloud" })
});

export const EXECUTION_LOCATIONS = Object.freeze(["on-device", "cloud"]);
export const PRIVACY_MODES = Object.freeze(["standard", "local-only"]);
export const MODALITIES = Object.freeze(["text", "voice"]);
export const CONFIRMATION_MODES = Object.freeze(["never", "risk-based", "always"]);
