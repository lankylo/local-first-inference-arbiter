import assert from "node:assert/strict";
import test from "node:test";

import { canonicalize, sha256 } from "../src/index.js";

test("canonicalization is stable across object key order", () => {
  const left = { z: 1, a: { y: 2, b: true } };
  const right = { a: { b: true, y: 2 }, z: 1 };
  assert.equal(canonicalize(left), canonicalize(right));
  assert.equal(sha256(left), sha256(right));
});

test("canonicalization rejects values that cannot be attested as JSON", () => {
  assert.throws(() => canonicalize({ value: undefined }), /JSON-compatible/);
  assert.throws(() => canonicalize(Number.NaN), /non-finite/);
});
