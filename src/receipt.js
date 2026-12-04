import { createHmac, randomUUID } from "node:crypto";
import { canonicalize, deepFreeze, sha256 } from "./canonical.js";

export const RECEIPT_SCHEMA_VERSION = "1.2";

const MIN_DIGEST_KEY_BYTES = 32;

export function assertDigestKey(digestKey) {
  if (digestKey === undefined) {
    return;
  }
  const length =
    typeof digestKey === "string"
      ? Buffer.byteLength(digestKey, "utf8")
      : digestKey instanceof Uint8Array
        ? digestKey.byteLength
        : -1;
  if (length < MIN_DIGEST_KEY_BYTES) {
    throw new TypeError(
      `digestKey must be a string or Uint8Array of at least ${MIN_DIGEST_KEY_BYTES} bytes.`
    );
  }
}

/**
 * Digest a request input or argument object for a receipt. With a digest key
 * the digest is an HMAC, so short or predictable values cannot be recovered
 * by guessing without the key.
 */
export function digestValue(value, digestKey) {
  const input = typeof value === "string" ? value : canonicalize(value);
  if (digestKey === undefined) {
    return `sha256:${sha256(input)}`;
  }
  return `hmac-sha256:${createHmac("sha256", digestKey).update(input, "utf8").digest("hex")}`;
}

function decisionView(decision, digestKey, confirmation) {
  if (!decision) {
    return null;
  }

  return {
    capabilityId: decision.capabilityId,
    confidence: decision.confidence,
    estimatedCost: { ...decision.estimatedCost },
    argumentsDigest: digestValue(decision.arguments ?? {}, digestKey),
    strategyId: decision.strategyId,
    strategyKind: decision.strategyKind,
    confirmation: confirmation ?? "not-required"
  };
}

function traceView(trace) {
  return trace.map(({ strategyId, status, reason }) => ({
    strategyId,
    status,
    ...(reason ? { reason } : {})
  }));
}

export function createDecisionReceipt({
  request,
  outcome,
  decision,
  trace,
  previousReceiptDigest = null,
  timestamp = new Date().toISOString(),
  eventId = randomUUID(),
  digestKey,
  confirmation,
  detectedDataClasses = [],
  dataClassification = "not-configured"
}) {
  assertDigestKey(digestKey);

  // Class names are policy labels such as "health", never request content.
  const dataClasses = [...new Set(request.dataClasses ?? [])].sort();

  const body = {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    eventId,
    timestamp,
    request: {
      inputDigest: digestValue(request.input, digestKey),
      inputStored: false,
      modality: request.modality ?? "text",
      privacy: request.privacy ?? "standard",
      dataClasses,
      detectedDataClasses: [...new Set(detectedDataClasses)].sort(),
      dataClassification
    },
    outcome,
    decision: decisionView(decision, digestKey, confirmation),
    routeTrace: traceView(trace),
    previousReceiptDigest
  };

  return deepFreeze({
    ...body,
    receiptDigest: `sha256:${sha256(body)}`
  });
}

export function verifyDecisionReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || !receipt.receiptDigest) {
    return false;
  }

  const { receiptDigest, ...body } = receipt;
  try {
    return receiptDigest === `sha256:${sha256(body)}`;
  } catch {
    return false;
  }
}

/**
 * Verify that each receipt is intact and links to the one before it. To
 * verify a segment that does not start at the beginning of a chain, pass the
 * digest of the receipt that precedes the segment.
 */
export function verifyReceiptChain(receipts, { previousReceiptDigest = null } = {}) {
  if (!Array.isArray(receipts)) {
    return false;
  }

  return receipts.every((receipt, index) => {
    if (!verifyDecisionReceipt(receipt)) {
      return false;
    }

    const expectedPrevious =
      index === 0 ? previousReceiptDigest : receipts[index - 1].receiptDigest;
    return receipt.previousReceiptDigest === expectedPrevious;
  });
}

export function canonicalReceipt(receipt) {
  return canonicalize(receipt);
}
