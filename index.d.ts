export type StrategyKind =
  | "deterministic"
  | "conventional-ml"
  | "local-small-model"
  | "cloud-llm";

export type ExecutionLocation = "on-device" | "cloud";
export type PrivacyMode = "standard" | "local-only";
export type Modality = "text" | "voice";
export type ConfirmationMode = "never" | "risk-based" | "always";

/** Known effects keep editor completion; any other string is allowed. */
export type Effect =
  | "read-only"
  | "device-state"
  | "external-communication"
  | "financial"
  | "physical-world"
  | (string & {});

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export interface ArbitrationRequest {
  input: string;
  modality?: Modality;
  privacy?: PrivacyMode;
  dataClasses?: string[];
}

/** Host-supplied context passed to strategies and capabilities. */
export interface ArbitrationContext {
  [key: string]: unknown;
}

export interface Capability<Arguments = JsonObject, Result = unknown> {
  id: string;
  description?: string;
  /** A missing or unrecognised effect requires confirmation under "risk-based". */
  effect?: Effect;
  /** Defaults to "risk-based". */
  confirmation?: ConfirmationMode;
  /** Must return exactly `true` for the arguments to be accepted. */
  validateArguments?(arguments_: Readonly<JsonObject>): boolean;
  execute(arguments_: Readonly<Arguments>, context: ArbitrationContext): Result | Promise<Result>;
}

export type CapabilityMetadata = Pick<
  Capability,
  "id" | "description" | "effect" | "confirmation"
>;

export interface Candidate {
  capabilityId: string;
  /** A finite number between 0 and 1. */
  confidence: number;
  /** Must be JSON-compatible: plain objects, arrays, strings, finite numbers, booleans, null. */
  arguments?: JsonObject;
}

export interface StrategyInput {
  request: ArbitrationRequest;
  context: ArbitrationContext;
  capabilities: CapabilityMetadata[];
  /** Aborted when the strategy's timeout elapses. */
  signal: AbortSignal;
}

interface StrategyBase {
  id: string;
  estimatedEnergy?: string;
  timeoutMs?: number;
  resolve(input: StrategyInput): Candidate | null | Promise<Candidate | null>;
}

export interface OnDeviceStrategy extends StrategyBase {
  kind: "deterministic" | "conventional-ml" | "local-small-model";
  execution: "on-device";
  network?: boolean;
  estimatedCloudTokens?: 0;
}

export interface CloudStrategy extends StrategyBase {
  kind: "cloud-llm";
  execution: "cloud";
  network?: true;
  estimatedCloudTokens: number;
}

export type Strategy = OnDeviceStrategy | CloudStrategy;

export type StrategyMetadata =
  | Omit<OnDeviceStrategy, "resolve">
  | Omit<CloudStrategy, "resolve">;

export interface NormalizedStrategy {
  id: string;
  kind: StrategyKind;
  execution: ExecutionLocation;
  network: boolean;
  estimatedCloudTokens: number;
  estimatedEnergy: string;
  timeoutMs: number | undefined;
  rank: number;
}

export interface Policy {
  allowNetwork?: boolean;
  maxCloudTokens?: number;
  confidenceThresholds?: Partial<Record<StrategyKind, number>>;
  cloudDeniedDataClasses?: string[];
  /** Effects that always require confirmation, even with confirmation "never". */
  confirmationEffects?: string[];
  /** Effects that "risk-based" capabilities may run without confirmation. */
  autoApprovedEffects?: string[];
  /** How long a confirmation token stays valid. Defaults to 5 minutes. */
  confirmationTtlMs?: number;
}

export interface Decision {
  strategyId: string;
  strategyKind: StrategyKind;
  capabilityId: string;
  confidence: number;
  arguments: Readonly<JsonObject>;
  estimatedCost: {
    cloudTokens: number;
    energy: string;
    network: boolean;
  };
}

export type RouteStatus = "skipped" | "failed" | "abstained" | "rejected" | "selected";

export interface RouteTraceEntry {
  strategyId: string;
  status: RouteStatus;
  reason?: string;
}

export type ConfirmationState = "not-required" | "required" | "confirmed";

/**
 * "failed" means `classifyData` threw, timed out, or returned something other
 * than an array of strings; every route that could disclose the request is then
 * skipped.
 */
export type DataClassificationStatus = "not-configured" | "completed" | "failed";

export interface DecisionReceipt {
  schemaVersion: "1.3";
  eventId: string;
  timestamp: string;
  request: {
    /** "sha256:<hex>", or "hmac-sha256:<hex>" when a digest key is configured. */
    inputDigest: string;
    inputStored: false;
    modality: string;
    privacy: string;
    /** Declared and detected data classes, sorted. Labels only, never content. */
    dataClasses: string[];
    /** Classes added by `classifyData` that the request did not declare. */
    detectedDataClasses: string[];
    dataClassification: DataClassificationStatus;
  };
  outcome: string;
  decision: null | {
    capabilityId: string;
    confidence: number;
    estimatedCost: Decision["estimatedCost"];
    argumentsDigest: string;
    strategyId: string;
    strategyKind: StrategyKind;
    confirmation: ConfirmationState;
  };
  routeTrace: RouteTraceEntry[];
  /** 1, 2, 3, … when the arbiter has `receiptChain` on; otherwise null. */
  sequence: number | null;
  previousReceiptDigest: string | null;
  receiptDigest: string;
}

/** The last receipt of a numbered chain, kept apart from the receipt log. */
export interface ReceiptChainHead {
  sequence: number;
  receiptDigest: string;
}

export type Outcome = "selected" | "confirmation-required" | "policy-blocked" | "unresolved";

export interface ArbitrationResult<Result = unknown> {
  outcome: Outcome;
  decision: Decision | null;
  execution: Result | null;
  trace: RouteTraceEntry[];
  receipt: DecisionReceipt;
  /**
   * Set when the outcome is "confirmation-required". Pass it back as
   * `RunOptions.confirmationToken` once the user has approved this exact
   * capability and arguments. Single-use, held in memory, and expires after
   * `Policy.confirmationTtlMs`.
   */
  confirmationToken: string | null;
}

export interface ArbiterOptions {
  capabilities: Capability<any, any>[];
  strategies: Strategy[];
  policy?: Policy;
  clock?: () => string;
  idFactory?: () => string;
  /** At least 32 bytes. Switches receipt input and argument digests to HMAC-SHA-256. */
  digestKey?: string | Uint8Array;
  /** Default timeout for every strategy; a strategy's own timeoutMs wins. */
  strategyTimeoutMs?: number;
  /** Receives strategy and classifyData errors, which are kept out of receipts. Errors it throws are ignored. */
  onStrategyError?: (
    error: unknown,
    strategy: { strategyId: string; kind: StrategyKind | "data-classifier" }
  ) => void;
  /**
   * Optional on-device data classifier, run before routing. Its classes are
   * added to the request's declared `dataClasses` and can never remove one.
   * It must be local, trusted code. If it fails, times out (`strategyTimeoutMs`)
   * or returns anything but an array of strings, every route that could
   * disclose the request is skipped.
   */
  classifyData?: (input: {
    request: ArbitrationRequest;
    context: ArbitrationContext;
    signal: AbortSignal;
  }) => string[] | Promise<string[]>;
  /**
   * Number and link every receipt this arbiter issues. `true` starts a new
   * chain at sequence 1; `{ head }` resumes after the last stored receipt (or a
   * saved `receiptChainHead`). `RunOptions.previousReceiptDigest` is then
   * rejected, because the arbiter links receipts itself.
   */
  receiptChain?: boolean | { head?: ReceiptChainHead | null };
}

export interface RunOptions {
  mode?: "decide" | "execute";
  context?: ArbitrationContext;
  /** Links receipts by hand. Not allowed when the arbiter has `receiptChain` on. */
  previousReceiptDigest?: string | null;
  /** Only honoured in "execute" mode. Consumed whether or not it matches. */
  confirmationToken?: string;
}

export class InferenceArbiter {
  constructor(options: ArbiterOptions);
  /** The last receipt issued (or resumed from), or null without receiptChain or before the first. */
  readonly receiptChainHead: Readonly<ReceiptChainHead> | null;
  run<Result = unknown>(
    request: ArbitrationRequest,
    options?: RunOptions
  ): Promise<ArbitrationResult<Result>>;
}

export class CapabilityExecutionError extends Error {
  name: "CapabilityExecutionError";
  readonly decision: Decision;
  readonly receipt: DecisionReceipt;
}

export function createInferenceArbiter(options: ArbiterOptions): InferenceArbiter;

export function createRegexStrategy(options: {
  id: string;
  rules: Array<{
    capabilityId: string;
    pattern: RegExp;
    confidence?: number;
    extract?: (match: RegExpExecArray, request: ArbitrationRequest) => JsonObject;
  }>;
}): OnDeviceStrategy;

export function createDelegateStrategy<M extends StrategyMetadata>(
  metadata: M,
  resolve: Strategy["resolve"]
): M & { resolve: Strategy["resolve"] };

export function normalizeStrategy(strategy: Strategy): NormalizedStrategy;
export function canonicalize(value: unknown): string;
export function sha256(value: unknown): string;
export function normalizePolicy(policy?: Policy): Readonly<Required<Policy>>;
export function createDecisionReceipt(input: {
  request: ArbitrationRequest;
  outcome: string;
  decision: Decision | null;
  trace: RouteTraceEntry[];
  previousReceiptDigest?: string | null;
  timestamp?: string;
  eventId?: string;
  digestKey?: string | Uint8Array;
  confirmation?: ConfirmationState;
  detectedDataClasses?: string[];
  dataClassification?: DataClassificationStatus;
  /** A positive integer, or null for an unnumbered receipt. */
  sequence?: number | null;
}): DecisionReceipt;
export function verifyDecisionReceipt(receipt: DecisionReceipt): boolean;
export function verifyReceiptChain(
  receipts: DecisionReceipt[],
  options?: {
    /** Digest of the receipt before a segment. */
    previousReceiptDigest?: string | null;
    /** Sequence of the receipt before a numbered segment. */
    previousSequence?: number;
    /** The expected last receipt; detects receipts deleted from the end. */
    head?: { receiptDigest: string; sequence?: number };
  }
): boolean;
export function canonicalReceipt(receipt: DecisionReceipt): string;

export interface CalibrationExample {
  request: ArbitrationRequest;
  /**
   * The capability (and optionally the exact arguments) that should handle
   * the request, or null when no capability should.
   */
  expected: { capabilityId: string; arguments?: JsonObject } | null;
}

export interface CalibrateOptions {
  /** Supplies the current thresholds and decides which examples each strategy may see. */
  policy?: Policy;
  /**
   * Passed to strategies as capability metadata. When given, candidates for an
   * unknown capability, or with arguments its validateArguments refuses, are
   * rejected as the arbiter would reject them.
   */
  capabilities?: Array<Pick<Capability<any, any>, "id" | "description" | "effect" | "confirmation" | "validateArguments">>;
  /** Minimum precision the recommended threshold must show at 95% confidence. Defaults to 0.95. */
  targetPrecision?: number;
  /** Thresholds to evaluate. Defaults to every observed confidence plus the current threshold. */
  thresholds?: number[];
  context?: ArbitrationContext;
  timeoutMs?: number;
  onStrategyError?: (error: unknown, strategy: { strategyId: string; kind: StrategyKind }) => void;
}

export interface CalibrationPoint {
  threshold: number;
  /** Examples the strategy would have taken at this threshold. */
  answered: number;
  correct: number;
  incorrect: number;
  /** answered / all examples. */
  coverage: number;
  /** correct / answered, or null when nothing was answered. */
  precision: number | null;
  /** Lower end of the 95% Wilson interval for precision, or null when nothing was answered. */
  precisionLowerBound: number | null;
}

export interface StrategyCalibration {
  strategyId: string;
  kind: StrategyKind;
  /** Valid candidates, before any threshold. */
  answered: number;
  abstained: number;
  rejected: number;
  failed: number;
  /** Examples the policy would not send to this strategy. */
  skipped: number;
  currentThreshold: number;
  current: CalibrationPoint;
  recommendedThreshold: number | null;
  recommended: CalibrationPoint | null;
  curve: CalibrationPoint[];
}

export interface CalibrationReport {
  examples: number;
  targetPrecision: number;
  strategies: StrategyCalibration[];
}

export function calibrate(
  examples: CalibrationExample[],
  strategies: Strategy[],
  options?: CalibrateOptions
): Promise<CalibrationReport>;

export interface ReceiptSummary {
  /** One receipt per arbiter.run call. */
  receipts: number;
  outcomes: Record<Outcome, number> & Record<string, number>;
  /** Receipts with outcome "selected", by the kind of strategy that resolved them. */
  resolvedBy: Record<StrategyKind, number>;
  resolvedOnDevice: { count: number; share: number | null };
  routes: Record<string, Record<RouteStatus, number>>;
  /** Present only when options.strategies is given. */
  disclosure: null | {
    /** Receipts where a cloud or networked strategy ran. */
    offDeviceRequests: number;
    offDeviceShare: number | null;
    /** Receipts where a cloud strategy ran. */
    cloudRequests: number;
    /** Sum of declared estimates for every cloud strategy that ran. */
    estimatedCloudTokens: number;
    /** baselineCloudTokens for each receipt that never reached the cloud, or null without a baseline. */
    avoidedCloudTokens: number | null;
  };
}

export function summarizeReceipts(
  receipts: DecisionReceipt[],
  options?: {
    /** The strategies the arbiter used, to tell which routes ran off-device. */
    strategies?: Strategy[];
    /** Estimated cloud tokens per request if every request went to the cloud. */
    baselineCloudTokens?: number;
  }
): ReceiptSummary;
