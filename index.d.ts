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

export interface DecisionReceipt {
  schemaVersion: "1.1";
  eventId: string;
  timestamp: string;
  request: {
    /** "sha256:<hex>", or "hmac-sha256:<hex>" when a digest key is configured. */
    inputDigest: string;
    inputStored: false;
    modality: string;
    privacy: string;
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
  previousReceiptDigest: string | null;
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
  /** Receives strategy errors, which are kept out of receipts. Errors it throws are ignored. */
  onStrategyError?: (error: unknown, strategy: { strategyId: string; kind: StrategyKind }) => void;
}

export interface RunOptions {
  mode?: "decide" | "execute";
  context?: ArbitrationContext;
  previousReceiptDigest?: string | null;
  /** Only honoured in "execute" mode. Consumed whether or not it matches. */
  confirmationToken?: string;
}

export class InferenceArbiter {
  constructor(options: ArbiterOptions);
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
}): DecisionReceipt;
export function verifyDecisionReceipt(receipt: DecisionReceipt): boolean;
export function verifyReceiptChain(
  receipts: DecisionReceipt[],
  options?: { previousReceiptDigest?: string | null }
): boolean;
export function canonicalReceipt(receipt: DecisionReceipt): string;
