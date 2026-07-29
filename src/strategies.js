const KINDS = new Set([
  "deterministic",
  "conventional-ml",
  "local-small-model",
  "cloud-llm"
]);

const EXECUTION_LOCATIONS = new Set(["on-device", "cloud"]);

function assertMetadata(metadata) {
  if (!metadata?.id || !KINDS.has(metadata.kind)) {
    throw new TypeError("A strategy requires an id and a supported kind.");
  }

  if (!EXECUTION_LOCATIONS.has(metadata.execution)) {
    throw new TypeError("Strategy execution must be 'on-device' or 'cloud'.");
  }

  if (metadata.kind === "cloud-llm" && !Number.isFinite(metadata.estimatedCloudTokens)) {
    throw new TypeError("Cloud strategies require an estimatedCloudTokens value.");
  }
}

export function createRegexStrategy({ id, rules }) {
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new TypeError("A regex strategy requires at least one rule.");
  }

  const compiledRules = rules.map((rule) => {
    if (!(rule.pattern instanceof RegExp) || !rule.capabilityId) {
      throw new TypeError("Each regex rule requires a RegExp and capabilityId.");
    }

    const flags = rule.pattern.flags.replace(/[gy]/g, "");
    return { ...rule, pattern: new RegExp(rule.pattern.source, flags) };
  });

  return Object.freeze({
    id,
    kind: "deterministic",
    execution: "on-device",
    network: false,
    estimatedCloudTokens: 0,
    estimatedEnergy: "low",
    async resolve({ request }) {
      for (const rule of compiledRules) {
        const match = rule.pattern.exec(request.input.trim());
        if (match) {
          return {
            capabilityId: rule.capabilityId,
            confidence: rule.confidence ?? 1,
            arguments: rule.extract ? rule.extract(match, request) : match.groups ?? {}
          };
        }
      }

      return null;
    }
  });
}

export function createDelegateStrategy(metadata, resolve) {
  assertMetadata(metadata);
  if (typeof resolve !== "function") {
    throw new TypeError("A delegate strategy requires a resolve function.");
  }

  return Object.freeze({
    network: metadata.execution === "cloud",
    estimatedCloudTokens: 0,
    estimatedEnergy: "unknown",
    ...metadata,
    resolve
  });
}
