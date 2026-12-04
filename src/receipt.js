import { createHmac, randomUUID } from "node:crypto";
import { canonicalize, deepFreeze, sha256 } from "./canonical.js";

export const RECEIPT_SCHEMA_VERSION = "1.3";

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
  dataClassification = "not-configured",
  sequence = null
}) {
  assertDigestKey(digestKey);
  if (sequence !== null && (!Number.isSafeInteger(sequence) || sequence < 1)) {
    throw new TypeError("Receipt sequence must be null or a positive integer.");
  }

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
    sequence,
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

// Receipts before schema 1.3 have no sequence field.
function sequenceOf(receipt) {
  return receipt.sequence ?? null;
}

/**
 * Verify that each receipt is intact and links to the one before it.
 *
 * - To verify a segment that does not start at the beginning of a chain, pass
 *   the digest (and, for numbered chains, the sequence) of the receipt that
 *   precedes it as `previousReceiptDigest` and `previousSequence`.
 * - Numbered receipts must count up by one with no gaps; a chain from its
 *   beginning starts at 1.
 * - Deleting receipts from the end leaves a valid shorter chain. Pass `head`,
 *   the `{ sequence, receiptDigest }` of the last receipt kept apart from the
 *   log (for example from `arbiter.receiptChainHead`), to detect that.
 */
export function verifyReceiptChain(
  receipts,
  { previousReceiptDigest = null, previousSequence, head } = {}
) {
  if (!Array.isArray(receipts)) {
    return false;
  }

  const numbered = receipts.length > 0 && sequenceOf(receipts[0]) !== null;
  if (previousSequence !== undefined && (!numbered || !Number.isSafeInteger(previousSequence))) {
    return false;
  }

  const linked = receipts.every((receipt, index) => {
    if (!verifyDecisionReceipt(receipt)) {
      return false;
    }

    const expectedPrevious =
      index === 0 ? previousReceiptDigest : receipts[index - 1].receiptDigest;
    if (receipt.previousReceiptDigest !== expectedPrevious) {
      return false;
    }

    const sequence = sequenceOf(receipt);
    if (!numbered) {
      return sequence === null;
    }
    if (!Number.isSafeInteger(sequence)) {
      return false;
    }
    if (index > 0) {
      return sequence === sequenceOf(receipts[index - 1]) + 1;
    }
    if (previousSequence !== undefined) {
      return sequence === previousSequence + 1;
    }
    // A chain from its beginning starts at 1. A segment given without
    // previousSequence may start anywhere.
    return previousReceiptDigest !== null || sequence === 1;
  });
  if (!linked) {
    return false;
  }

  if (head !== undefined) {
    const last = receipts.at(-1);
    if (!head || !last || last.receiptDigest !== head.receiptDigest) {
      return false;
    }
    if (head.sequence !== undefined && sequenceOf(last) !== head.sequence) {
      return false;
    }
  }
  return true;
}

export function canonicalReceipt(receipt) {
  return canonicalize(receipt);
}
