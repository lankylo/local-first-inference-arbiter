import assert from "node:assert/strict";
import test from "node:test";

import { calibrate } from "../src/index.js";
import { wilsonLowerBound } from "../src/calibration.js";
import { cloudSpy, localModelSpy, timerCapability, timerGrammar } from "./helpers.mjs";

const timer = (durationSeconds) => ({
  capabilityId: "device.timer.set",
  arguments: { durationSeconds }
});

// A local model whose answer for each input is fixed by the test.
function scriptedModel(answers) {
  return localModelSpy(({ request }) => answers[request.input] ?? null);
}

test("reports precision and coverage at each threshold", async () => {
  const { strategy } = scriptedModel({
    a: { ...timer(60), confidence: 0.95 },
    b: { ...timer(120), confidence: 0.9 },
    c: { ...timer(60), confidence: 0.85 }
  });

  const report = await calibrate(
    [
      { request: { input: "a" }, expected: timer(60) },
      { request: { input: "b" }, expected: timer(120) },
      { request: { input: "c" }, expected: null },
      { request: { input: "d" }, expected: timer(60) }
    ],
    [strategy]
  );

  assert.equal(report.examples, 4);
  assert.equal(report.targetPrecision, 0.95);
  const [result] = report.strategies;
  assert.equal(result.strategyId, "local-model");
  assert.equal(result.kind, "local-small-model");
  assert.deepEqual(
    { answered: result.answered, abstained: result.abstained },
    { answered: 3, abstained: 1 }
  );

  // Observed confidences plus the current default threshold for the kind.
  assert.deepEqual(
    result.curve.map((entry) => entry.threshold),
    [0.85, 0.88, 0.9, 0.95]
  );
  assert.deepEqual(
    result.curve.map(({ answered, correct, incorrect, coverage, precision }) => ({
      answered,
      correct,
      incorrect,
      coverage,
      precision
    })),
    [
      { answered: 3, correct: 2, incorrect: 1, coverage: 0.75, precision: 2 / 3 },
      { answered: 2, correct: 2, incorrect: 0, coverage: 0.5, precision: 1 },
      { answered: 2, correct: 2, incorrect: 0, coverage: 0.5, precision: 1 },
      { answered: 1, correct: 1, incorrect: 0, coverage: 0.25, precision: 1 }
    ]
  );

  assert.equal(result.currentThreshold, 0.88);
  assert.equal(result.current.answered, 2);
  // Two correct answers are far too few to show 95% precision.
  assert.equal(result.recommendedThreshold, null);
  assert.equal(result.recommended, null);
});

test("recommends the lowest threshold whose precision lower bound meets the target", async () => {
  const { strategy } = scriptedModel({
    a: { ...timer(60), confidence: 0.95 },
    b: { ...timer(120), confidence: 0.9 },
    c: { ...timer(60), confidence: 0.85 }
  });

  const report = await calibrate(
    [
      { request: { input: "a" }, expected: timer(60) },
      { request: { input: "b" }, expected: timer(120) },
      { request: { input: "c" }, expected: null }
    ],
    [strategy],
    { targetPrecision: 0.3 }
  );

  const [result] = report.strategies;
  // 2 of 3 correct at 0.85 has a lower bound of about 0.21; 2 of 2 at 0.88
  // has about 0.34.
  assert.ok(result.curve[0].precisionLowerBound < 0.3);
  assert.equal(result.recommendedThreshold, 0.88);
  assert.equal(result.recommended.threshold, 0.88);
});

test("needs about 73 correct answers before recommending at 95% precision", async () => {
  const examples = (count) =>
    Array.from({ length: count }, (_, index) => ({
      request: { input: `set a timer for ${index + 1} minutes` },
      expected: timer((index + 1) * 60)
    }));

  const short = await calibrate(examples(72), [timerGrammar()]);
  assert.equal(short.strategies[0].recommendedThreshold, null);

  const enough = await calibrate(examples(73), [timerGrammar()]);
  assert.equal(enough.strategies[0].recommendedThreshold, 0.99);
  assert.equal(enough.strategies[0].recommended.answered, 73);
});

test("wrong arguments count as incorrect", async () => {
  const report = await calibrate(
    [{ request: { input: "set a timer for 2 minutes" }, expected: timer(60) }],
    [timerGrammar()],
    { thresholds: [0.5] }
  );
  const [entry] = report.strategies[0].curve;
  assert.deepEqual([entry.answered, entry.correct, entry.incorrect], [1, 0, 1]);
});

test("does not send a request to a strategy the policy would skip", async () => {
  const { strategy, calls } = cloudSpy({ ...timer(60), confidence: 1 });

  const report = await calibrate(
    [
      { request: { input: "private", privacy: "local-only" }, expected: timer(60) },
      { request: { input: "health", dataClasses: ["health"] }, expected: timer(60) },
      { request: { input: "ordinary" }, expected: timer(60) }
    ],
    [strategy]
  );

  assert.deepEqual(
    calls.map((call) => call.request.input),
    ["ordinary"]
  );
  const [result] = report.strategies;
  assert.equal(result.skipped, 2);
  assert.equal(result.answered, 1);
  // Coverage is measured against every example, including skipped ones.
  assert.equal(result.current.coverage, 1 / 3);
});

test("candidates the arbiter would reject are never counted as answers", async () => {
  const capabilities = [
    { ...timerCapability(), validateArguments: (args) => args.durationSeconds > 0 }
  ];
  const { strategy } = scriptedModel({
    unknown: { capabilityId: "device.unknown", confidence: 1, arguments: {} },
    confidence: { ...timer(60), confidence: Number.NaN },
    invalid: { ...timer(-5), confidence: 1 },
    date: { capabilityId: "device.timer.set", confidence: 1, arguments: { at: new Date(0) } }
  });
  const failing = localModelSpy(() => {
    throw new Error("adapter crashed with private text");
  });
  const slow = localModelSpy(() => new Promise(() => {}), { id: "slow", timeoutMs: 5 });
  const errors = [];

  const report = await calibrate(
    ["unknown", "confidence", "invalid", "date"].map((input) => ({
      request: { input },
      expected: timer(60)
    })),
    [strategy],
    { capabilities }
  );
  const [result] = report.strategies;
  assert.deepEqual(
    [result.answered, result.rejected],
    [0, 4]
  );
  assert.equal(result.current.answered, 0);
  assert.equal(result.current.precision, null);
  assert.equal(result.current.precisionLowerBound, null);

  const failures = await calibrate(
    [{ request: { input: "x" }, expected: timer(60) }],
    [failing.strategy, slow.strategy],
    { onStrategyError: (error, info) => errors.push([error.name, info.strategyId]) }
  );
  assert.deepEqual(
    failures.strategies.map((item) => [item.strategyId, item.failed]),
    [
      ["local-model", 1],
      ["slow", 1]
    ]
  );
  assert.deepEqual(errors, [
    ["Error", "local-model"],
    ["StrategyTimeoutError", "slow"]
  ]);
});

test("uses policy thresholds and caller-supplied cut points", async () => {
  const report = await calibrate(
    [{ request: { input: "set a timer for 1 minute" }, expected: timer(60) }],
    [timerGrammar()],
    {
      policy: { confidenceThresholds: { deterministic: 0.5 } },
      thresholds: [1, 0.2, 0.2]
    }
  );
  const [result] = report.strategies;
  assert.equal(result.currentThreshold, 0.5);
  assert.deepEqual(
    result.curve.map((entry) => entry.threshold),
    [0.2, 1]
  );
});

test("rejects malformed input", async () => {
  const strategies = [timerGrammar()];
  const example = { request: { input: "x" }, expected: null };

  await assert.rejects(calibrate([], strategies), TypeError);
  await assert.rejects(calibrate([example], []), TypeError);
  await assert.rejects(calibrate([{ request: { input: "x" } }], strategies), /expected/);
  await assert.rejects(
    calibrate([{ request: { input: "x", privacy: "local_only" }, expected: null }], strategies),
    /Example 0/
  );
  await assert.rejects(
    calibrate(
      [{ request: { input: "x" }, expected: { capabilityId: "a", arguments: { at: new Date() } } }],
      strategies
    ),
    /JSON-compatible/
  );
  await assert.rejects(calibrate([example], strategies, { targetPrecision: 0 }), TypeError);
  await assert.rejects(calibrate([example], strategies, { thresholds: [1.5] }), TypeError);
  await assert.rejects(calibrate([example], strategies, { thresholds: [] }), TypeError);
  await assert.rejects(calibrate([example], [timerGrammar(), timerGrammar()]), /Duplicate/);
});

test("the Wilson lower bound matches known values", () => {
  assert.equal(wilsonLowerBound(0, 0), null);
  assert.equal(wilsonLowerBound(0, 10), 0);
  // With every answer correct the bound is n / (n + z^2).
  const z2 = 1.959963984540054 ** 2;
  assert.ok(Math.abs(wilsonLowerBound(50, 50) - 50 / (50 + z2)) < 1e-12);
  // A textbook value: 8 of 10 has a 95% Wilson interval starting near 0.490.
  assert.ok(Math.abs(wilsonLowerBound(8, 10) - 0.4902) < 1e-3);
});
