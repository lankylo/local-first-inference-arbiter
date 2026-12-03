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

test("canonicalization rejects class instances instead of hashing them as {}", () => {
  for (const value of [new Date(0), new Map([["a", 1]]), new Set([1]), /x/, new (class Point {})()]) {
    assert.throws(() => canonicalize({ value }), /JSON-compatible/, String(value));
  }
});

test("canonicalization rejects sparse arrays", () => {
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => canonicalize([1, , 2]), /JSON-compatible/);
});

test("canonicalization accepts null-prototype objects", () => {
  const value = Object.assign(Object.create(null), { b: 1, a: 2 });
  assert.equal(canonicalize(value), '{"a":2,"b":1}');
});
