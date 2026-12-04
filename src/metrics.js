import { STRATEGY_KINDS } from "./constants.js";
import { normalizeStrategy } from "./strategies.js";

const OUTCOMES = Object.freeze([
  "selected",
  "confirmation-required",
  "policy-blocked",
  "unresolved"
]);
const ROUTE_STATUSES = Object.freeze(["selected", "rejected", "abstained", "failed", "skipped"]);

function share(count, total) {
  return total === 0 ? null : count / total;
}

function strategyIndex(strategies) {
  if (strategies === undefined) {
    return null;
  }
  if (!Array.isArray(strategies)) {
    throw new TypeError("summarizeReceipts options.strategies must be an array.");
  }
  const byId = new Map();
  for (const strategy of strategies) {
    const metadata = normalizeStrategy(strategy);
    if (byId.has(metadata.id)) {
      throw new TypeError(`Duplicate strategy id: ${metadata.id}`);
    }
    byId.set(metadata.id, metadata);
  }
  return byId;
}

/**
 * Summarise decision receipts: which tier resolved each request, how each
 * route behaved, and, given the strategies, how many requests reached a cloud
 * or networked route.
 *
 * Counts are per receipt, that is per `arbiter.run` call. A request that
 * needed confirmation has two receipts: one `confirmation-required` and one
 * `selected`. Receipts are not verified here; check them with
 * `verifyReceiptChain` first if they came from elsewhere.
 */
export function summarizeReceipts(receipts, options = {}) {
  if (!Array.isArray(receipts)) {
    throw new TypeError("summarizeReceipts requires an array of receipts.");
  }
  if (options === null || typeof options !== "object") {
    throw new TypeError("summarizeReceipts options must be an object.");
  }

  const strategies = strategyIndex(options.strategies);
  const { baselineCloudTokens } = options;
  if (baselineCloudTokens !== undefined) {
    if (!Number.isFinite(baselineCloudTokens) || baselineCloudTokens < 0) {
      throw new TypeError("summarizeReceipts options.baselineCloudTokens must be a non-negative number.");
    }
    if (!strategies) {
      throw new TypeError(
        "summarizeReceipts options.baselineCloudTokens needs options.strategies to tell which " +
          "requests reached the cloud."
      );
    }
  }

  const outcomes = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
  const resolvedBy = Object.fromEntries(Object.keys(STRATEGY_KINDS).map((kind) => [kind, 0]));
  const routes = {};
  let resolvedOnDevice = 0;
  let offDeviceRequests = 0;
  let cloudRequests = 0;
  let estimatedCloudTokens = 0;

  receipts.forEach((receipt, index) => {
    if (
      !receipt ||
      typeof receipt !== "object" ||
      typeof receipt.outcome !== "string" ||
      !Array.isArray(receipt.routeTrace)
    ) {
      throw new TypeError(`Receipt ${index} is not a decision receipt.`);
    }

    outcomes[receipt.outcome] = (outcomes[receipt.outcome] ?? 0) + 1;

    if (receipt.outcome === "selected" && receipt.decision) {
      const { strategyKind } = receipt.decision;
      resolvedBy[strategyKind] = (resolvedBy[strategyKind] ?? 0) + 1;
      if (strategyKind !== "cloud-llm") {
        resolvedOnDevice += 1;
      }
    }

    let disclosed = false;
    let reachedCloud = false;
    for (const { strategyId, status } of receipt.routeTrace) {
      routes[strategyId] ??= Object.fromEntries(ROUTE_STATUSES.map((item) => [item, 0]));
      routes[strategyId][status] = (routes[strategyId][status] ?? 0) + 1;

      if (!strategies || status === "skipped") {
        continue;
      }
      const metadata = strategies.get(strategyId);
      if (!metadata) {
        // Fail closed: an unknown route could have disclosed the request.
        throw new TypeError(
          `Receipt ${index} names strategy ${strategyId}, which is not in options.strategies.`
        );
      }
      if (metadata.execution === "cloud" || metadata.network) {
        disclosed = true;
      }
      if (metadata.execution === "cloud") {
        reachedCloud = true;
        estimatedCloudTokens += metadata.estimatedCloudTokens;
      }
    }
    if (disclosed) {
      offDeviceRequests += 1;
    }
    if (reachedCloud) {
      cloudRequests += 1;
    }
  });

  const total = receipts.length;
  return {
    receipts: total,
    outcomes,
    resolvedBy,
    resolvedOnDevice: { count: resolvedOnDevice, share: share(resolvedOnDevice, total) },
    routes,
    disclosure: strategies
      ? {
          offDeviceRequests,
          offDeviceShare: share(offDeviceRequests, total),
          cloudRequests,
          estimatedCloudTokens,
          avoidedCloudTokens:
            baselineCloudTokens === undefined
              ? null
              : baselineCloudTokens * (total - cloudRequests)
        }
      : null
  };
}
