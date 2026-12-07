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

// The creator's name and location are withheld from the repository. The
// master digest commits to them, and the creator can prove the commitment by
// supplying both values:
//
//   PROVENANCE_CREATOR="..." PROVENANCE_LOCATION="..." npm run provenance:verify
const { PROVENANCE_CREATOR: creator, PROVENANCE_LOCATION: location } = process.env;
if (creator !== undefined || location !== undefined) {
  assert.ok(creator && location, "Set both PROVENANCE_CREATOR and PROVENANCE_LOCATION.");
  const canonicalInput = [
    provenance.project.name,
    provenance.project.uuid,
    creator,
    location,
    provenance.project.provenance_date
  ].join("|");
  assert.equal(
    sha256(canonicalInput),
    provenance.commitment.master_digest,
    "The creator and location do not match the master commitment."
  );
  console.log("Creator and location match the master commitment.");
}

assert.match(provenance.commitment.master_digest, /^[0-9a-f]{64}$/);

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
