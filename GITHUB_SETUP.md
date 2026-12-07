# GitHub publishing and provenance

This repository is prepared as a code-only GitHub package. It intentionally has
no navigable product interface or GitHub Pages deployment.

## 1. Create the repository

1. Create a new public repository on GitHub.
2. Do not initialise it with a README, `.gitignore`, or licence.
3. Upload the complete package, preserving the hidden `.github` folder.
4. Commit the files to `main`.

For stronger origin evidence, make the first public commit with a
GitHub-verified signing key.

## 2. Confirm continuous verification

The **Verify package** workflow checks the provenance commitments, tests the
router, and executes the timer example on pushes and pull requests.

## 3. Confirm the provenance workflow

The first push to `main` also runs **Create provenance attestation**. It:

1. runs the complete verification suite;
2. creates an exact ZIP archive from the recorded commit;
3. writes its SHA-256 fingerprint to `SHA256SUMS.txt`;
4. creates a GitHub artifact attestation for the archive; and
5. preserves the archive and checksum as a workflow artifact.

GitHub artifact attestations are available for public repositories on current
GitHub plans. Private-repository attestation requires an eligible GitHub
Enterprise Cloud plan.

Download `local-first-inference-arbiter-provenance` from the successful
workflow. Keep the ZIP and `SHA256SUMS.txt` together in at least two controlled
locations. Workflow artifacts are not permanent archival storage.

Verify a downloaded archive with GitHub CLI:

```bash
gh attestation verify local-first-inference-arbiter-<commit>.zip \
  -R OWNER/REPOSITORY
```

## 4. Create the original-concept release

Create a signed tag and GitHub release:

```text
v0.1.0-original-concept
```

Suggested title:

```text
Original concept release — 29 July 2026
```

Suggested description:

```text
Original public release of Local-First Inference Arbiter by lankylo.

Provenance date: 29 July 2026.
Project UUID: c2c09b18-964c-4cbc-af36-10fe664afb33.

The attached source archive was generated and cryptographically attested
through GitHub Actions. Its SHA-256 fingerprint is recorded in
SHA256SUMS.txt.
```

Upload the workflow-generated ZIP and checksum to the release.

## 5. Preserve independent evidence

- Publish the signing-key fingerprint in the GitHub profile.
- Keep private keys and recovery material offline.
- Obtain an independent RFC 3161 timestamp for the release hash.
- Preserve the archive, checksum, signature, timestamp token, and public key
  outside GitHub.

The project stores no identity number. Never commit identity documents, private
keys, authentication tokens, or recovery material.

## 6. Evidence layers

`PROVENANCE.json` records the creator's handle, date, project UUID, master
commitment, and three derived origin markers. These markers are identifiers,
not secrets. The master commitment covers the creator's name and location,
which are not stored in the repository; set `PROVENANCE_CREATOR` and
`PROVENANCE_LOCATION` when running `npm run provenance:verify` to check them.

The signed Git history, GitHub-attested release archive, SHA-256 checksum, and
independent timestamp provide the stronger provenance chain.

Runtime decision receipts are a separate evidence layer. They attest the
internal consistency of routing records, not authorship of the repository.

## 7. Rights

The repository was first published without an open-source licence. Since
4 December 2026 it is licensed under the Apache License, Version 2.0; see
[LICENSE](LICENSE), [NOTICE](NOTICE), and [COPYRIGHT.md](COPYRIGHT.md).

This package records provenance and licensing; it is not a substitute for legal
advice or formal registration.
