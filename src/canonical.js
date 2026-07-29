import { createHash } from "node:crypto";

/**
 * Produce stable JSON for hashing. Objects are sorted by key; array order is
 * retained. Only JSON-compatible values are accepted.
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
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }

  if (typeof value === "object") {
    const entries = Object.entries(value);
    for (const [, item] of entries) {
      if (item === undefined || typeof item === "function" || typeof item === "symbol") {
        throw new TypeError("Canonical JSON accepts JSON-compatible values only.");
      }
    }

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
