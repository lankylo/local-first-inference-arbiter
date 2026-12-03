import { createDelegateStrategy, createRegexStrategy } from "../src/index.js";

export const fixedClock = () => "2026-07-29T08:00:00.000Z";

export function idSequence() {
  let next = 0;
  return () => `event-${++next}`;
}

export function timerCapability(executions = []) {
  return {
    id: "device.timer.set",
    effect: "device-state",
    confirmation: "never",
    async execute(arguments_) {
      executions.push(arguments_);
      return { accepted: true };
    }
  };
}

export function timerGrammar() {
  return createRegexStrategy({
    id: "timer-grammar",
    rules: [
      {
        capabilityId: "device.timer.set",
        pattern: /^set (?:a )?timer for (?<minutes>\d+) minutes?$/i,
        extract: (match) => ({
          durationSeconds: Number(match.groups.minutes) * 60
        })
      }
    ]
  });
}

/**
 * A delegate strategy that records how often it was called and returns
 * `candidate` (or calls it when it is a function).
 */
export function spyStrategy(metadata, candidate = null) {
  const calls = [];
  const strategy = createDelegateStrategy(
    { estimatedCloudTokens: metadata.execution === "cloud" ? 50 : undefined, ...metadata },
    async (input) => {
      calls.push(input);
      return typeof candidate === "function" ? candidate(input) : candidate;
    }
  );
  return { strategy, calls };
}

export function cloudSpy(candidate = null, extra = {}) {
  return spyStrategy(
    { id: "cloud", kind: "cloud-llm", execution: "cloud", estimatedCloudTokens: 80, ...extra },
    candidate
  );
}

export function localModelSpy(candidate = null, extra = {}) {
  return spyStrategy(
    { id: "local-model", kind: "local-small-model", execution: "on-device", ...extra },
    candidate
  );
}
