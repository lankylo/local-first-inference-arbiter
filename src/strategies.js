import { EXECUTION_LOCATIONS, STRATEGY_KINDS } from "./constants.js";

/**
 * Validate strategy metadata and return the normalised metadata the arbiter
 * relies on. Fails closed on contradictory declarations:
 *
 * - each kind has one permitted execution location;
 * - cloud strategies always use the network and must declare a finite,
 *   non-negative cloud-token estimate;
 * - on-device strategies may not declare cloud tokens.
 */
export function normalizeStrategy(strategy) {
  if (!strategy || typeof strategy !== "object") {
    throw new TypeError("A strategy must be an object.");
  }

  const { id, kind, execution } = strategy;

  if (typeof id !== "string" || id === "") {
    throw new TypeError("A strategy requires a non-empty string id.");
  }

  if (!(kind in STRATEGY_KINDS)) {
    throw new TypeError(`Strategy ${id} has an unsupported kind.`);
  }

  if (!EXECUTION_LOCATIONS.includes(execution)) {
    throw new TypeError(`Strategy ${id} execution must be 'on-device' or 'cloud'.`);
  }

  const expectedExecution = STRATEGY_KINDS[kind].execution;
  if (execution !== expectedExecution) {
    throw new TypeError(
      `Strategy ${id} is kind '${kind}', which must run '${expectedExecution}'.`
    );
  }

  if (typeof strategy.resolve !== "function") {
    throw new TypeError(`Strategy ${id} requires a resolve function.`);
  }

  if (strategy.network !== undefined && typeof strategy.network !== "boolean") {
    throw new TypeError(`Strategy ${id} network must be a boolean.`);
  }

  const cloud = execution === "cloud";
  if (cloud && strategy.network === false) {
    throw new TypeError(`Strategy ${id} runs in the cloud and cannot declare network: false.`);
  }

  const tokens = strategy.estimatedCloudTokens;
  if (cloud) {
    if (!Number.isFinite(tokens) || tokens < 0) {
      throw new TypeError(
        `Cloud strategy ${id} requires a finite, non-negative estimatedCloudTokens value.`
      );
    }
  } else if (tokens !== undefined && tokens !== 0) {
    throw new TypeError(`On-device strategy ${id} cannot declare cloud tokens.`);
  }

  const timeoutMs = strategy.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new TypeError(`Strategy ${id} timeoutMs must be a positive number.`);
  }

  return Object.freeze({
    id,
    kind,
    execution,
    network: cloud ? true : Boolean(strategy.network),
    estimatedCloudTokens: cloud ? tokens : 0,
    estimatedEnergy: strategy.estimatedEnergy ?? "unknown",
    timeoutMs,
    rank: STRATEGY_KINDS[kind].rank
  });
}

// Optional groups that did not participate in the match are omitted rather
// than passed as undefined, which is not a JSON value.
function namedGroups(match) {
  return Object.fromEntries(
    Object.entries(match.groups ?? {}).filter(([, value]) => value !== undefined)
  );
}

export function createRegexStrategy({ id, rules } = {}) {
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new TypeError("A regex strategy requires at least one rule.");
  }

  const compiledRules = rules.map((rule) => {
    if (!(rule?.pattern instanceof RegExp) || !rule.capabilityId) {
      throw new TypeError("Each regex rule requires a RegExp and capabilityId.");
    }

    const flags = rule.pattern.flags.replace(/[gy]/g, "");
    return { ...rule, pattern: new RegExp(rule.pattern.source, flags) };
  });

  const strategy = Object.freeze({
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
            arguments: rule.extract
              ? rule.extract(match, request)
              : namedGroups(match)
          };
        }
      }

      return null;
    }
  });

  normalizeStrategy(strategy);
  return strategy;
}

export function createDelegateStrategy(metadata, resolve) {
  if (typeof resolve !== "function") {
    throw new TypeError("A delegate strategy requires a resolve function.");
  }

  const strategy = Object.freeze({
    estimatedEnergy: "unknown",
    ...metadata,
    network: metadata?.network ?? metadata?.execution === "cloud",
    resolve
  });

  normalizeStrategy(strategy);
  return strategy;
}
