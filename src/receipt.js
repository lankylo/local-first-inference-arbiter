import { randomUUID } from "node:crypto";
import { canonicalize, sha256 } from "./canonical.js";

function decisionView(decision) {
  if (!decision) {
    return null;
  }

  return {
    capabilityId: decision.capabilityId,
    confidence: decision.confidence,
    estimatedCost: decision.estimatedCost,
    argumentsDigest: `sha256:${sha256(decision.arguments ?? {})}`,
    strategyId: decision.strategyId,
    strategyKind: decision.strategyKind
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
  eventId = randomUUID()
}) {
  const body = {
    schemaVersion: "1.0",
    eventId,
    timestamp,
    request: {
      inputDigest: `sha256:${sha256(request.input)}`,
      inputStored: false,
      modality: request.modality ?? "text",
      privacy: request.privacy ?? "standard"
    },
    outcome,
    decision: decisionView(decision),
    routeTrace: traceView(trace),
    previousReceiptDigest
  };

  return Object.freeze({
    ...body,
    receiptDigest: `sha256:${sha256(body)}`
  });
}

export function verifyDecisionReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || !receipt.receiptDigest) {
    return false;
  }

  const { receiptDigest, ...body } = receipt;
  return receiptDigest === `sha256:${sha256(body)}`;
}

export function verifyReceiptChain(receipts) {
  if (!Array.isArray(receipts)) {
    return false;
  }

  return receipts.every((receipt, index) => {
    if (!verifyDecisionReceipt(receipt)) {
      return false;
    }

    const expectedPrevious =
      index === 0 ? null : receipts[index - 1].receiptDigest;
    return receipt.previousReceiptDigest === expectedPrevious;
  });
}

export function canonicalReceipt(receipt) {
  return canonicalize(receipt);
}
