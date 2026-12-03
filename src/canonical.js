import { createHash } from "node:crypto";

function isPlainObject(value) {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Produce stable JSON for hashing. Objects are sorted by key; array order is
 * retained. Only JSON-compatible values are accepted: class instances such as
 * Date or Map are rejected rather than silently hashed as "{}".
 */
export function canonicalize(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Canonical JSON does not support non-finite numbers.");
    }
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    // Array.from turns holes into undefined, which is then rejected.
    return `[${Array.from(value, (item) => canonicalize(item)).join(",")}]`;
  }

  if (typeof value === "object" && isPlainObject(value)) {
    const entries = Object.entries(value);
    return `{${entries
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`)
      .join(",")}}`;
  }

  throw new TypeError("Canonical JSON accepts JSON-compatible values only.");
}

export function sha256(value) {
  const input = typeof value === "string" ? value : canonicalize(value);
  return createHash("sha256").update(input, "utf8").digest("hex");
}

// For acyclic JSON values only.
export function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }
  return value;
}
