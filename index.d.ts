export type StrategyKind =
  | "deterministic"
  | "conventional-ml"
  | "local-small-model"
  | "cloud-llm";

export type ExecutionLocation = "on-device" | "cloud";
export type PrivacyMode = "standard" | "local-only";
export type Effect =
  | "read-only"
  | "device-state"
  | "external-communication"
  | "financial"
  | "physical-world"
  | string;

export interface ArbitrationRequest {
  input: string;
  modality?: "text" | "voice";
  privacy?: PrivacyMode;
  dataClasses?: string[];
}

export interface Capability<Arguments = Record<string, unknown>, Result = unknown> {
  id: string;
  description?: string;
  effect?: Effect;
  confirmation?: "never" | "risk-based" | "always";
  execute(arguments_: Arguments, context: ArbitrationContext): Result | Promise<Result>;
}

export interface ArbitrationContext {
  confirmed?: boolean;
  [key: string]: unknown;
}

export interface Candidate {
  capabilityId: string;
  confidence: number;
  arguments?: Record<string, unknown>;
}

export interface Strategy {
  id: string;
  kind: StrategyKind;
  execution: ExecutionLocation;
  network: boolean;
  estimatedCloudTokens: number;
  estimatedEnergy?: string;
  resolve(input: {
    request: ArbitrationRequest;
    context: ArbitrationContext;
    capabilities: Array<Omit<Capability, "execute">>;
  }): Candidate | null | Promise<Candidate | null>;
}

export interface Policy {
  allowNetwork?: boolean;
  maxCloudTokens?: number;
  confidenceThresholds?: Partial<Record<StrategyKind, number>>;
  cloudDeniedDataClasses?: string[];
  confirmationEffects?: string[];
}

export interface Decision {
  strategyId: string;
  strategyKind: StrategyKind;
  capabilityId: string;
  confidence: number;
  arguments: Record<string, unknown>;
  estimatedCost: {
    cloudTokens: number;
    energy: string;
    network: boolean;
  };
}

export interface RouteTraceEntry {
  strategyId: string;
  status: "skipped" | "failed" | "abstained" | "rejected" | "selected";
  reason?: string;
}

export interface DecisionReceipt {
  schemaVersion: "1.0";
  eventId: string;
  timestamp: string;
  request: {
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
  };
  routeTrace: RouteTraceEntry[];
  previousReceiptDigest: string | null;
  receiptDigest: string;
}

export interface ArbitrationResult<Result = unknown> {
  outcome: "selected" | "confirmation-required" | "policy-blocked" | "unresolved";
  decision: Decision | null;
  execution: Result | null;
  trace: RouteTraceEntry[];
  receipt: DecisionReceipt;
}

export interface ArbiterOptions {
  capabilities: Capability[];
  strategies: Strategy[];
  policy?: Policy;
  clock?: () => string;
  idFactory?: () => string;
}

export interface RunOptions {
  mode?: "decide" | "execute";
  context?: ArbitrationContext;
  previousReceiptDigest?: string | null;
}

export class InferenceArbiter {
  constructor(options: ArbiterOptions);
  run(request: ArbitrationRequest, options?: RunOptions): Promise<ArbitrationResult>;
}

export function createInferenceArbiter(options: ArbiterOptions): InferenceArbiter;

export function createRegexStrategy(options: {
  id: string;
  rules: Array<{
    capabilityId: string;
    pattern: RegExp;
    confidence?: number;
    extract?: (
      match: RegExpExecArray,
      request: ArbitrationRequest
    ) => Record<string, unknown>;
  }>;
}): Strategy;

export function createDelegateStrategy(
  metadata: Omit<Strategy, "resolve">,
  resolve: Strategy["resolve"]
): Strategy;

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
}): DecisionReceipt;
export function verifyDecisionReceipt(receipt: DecisionReceipt): boolean;
export function verifyReceiptChain(receipts: DecisionReceipt[]): boolean;
export function canonicalReceipt(receipt: DecisionReceipt): string;
