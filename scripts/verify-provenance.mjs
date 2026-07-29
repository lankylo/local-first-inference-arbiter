import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { sha256 } from "../src/canonical.js";

const root = new URL("../", import.meta.url);
const provenance = JSON.parse(
  await readFile(new URL("PROVENANCE.json", root), "utf8")
);
const packageJson = JSON.parse(
  await readFile(new URL("package.json", root), "utf8")
);
const source = await readFile(new URL("src/index.js", root), "utf8");

const canonicalInput = [
  provenance.project.name,
  provenance.project.uuid,
  provenance.origin.creator,
  provenance.origin.location,
  provenance.project.provenance_date
].join("|");

assert.equal(canonicalInput, provenance.commitment.canonical_input);
assert.equal(sha256(canonicalInput), provenance.commitment.master_digest);

for (const marker of provenance.markers) {
  assert.equal(
    sha256(`${provenance.commitment.master_digest}|${marker.derivation_label}`),
    marker.digest,
    `Invalid derived digest for ${marker.id}`
  );
}

const sourceMarker = provenance.markers.find(
  (marker) => marker.id === "LFIA-SOURCE-01"
);
assert.match(source, new RegExp(`${sourceMarker.id} sha256:${sourceMarker.digest}`));

const packageMarker = provenance.markers.find(
  (marker) => marker.id === "LFIA-PACKAGE-03"
);
assert.equal(packageJson.provenance.project_uuid, provenance.project.uuid);
assert.equal(packageJson.provenance.marker_id, packageMarker.id);
assert.equal(packageJson.provenance.marker_digest, packageMarker.digest);

console.log("Provenance commitments verified.");
