# Restore history across storage providers

Two wallet actions can refer to the same transaction. An output can still
have the correct amount and outpoint after a restore attaches it to the
wrong action. This supplemental ISI-3 check compares the action references
and their links to outputs and transaction proofs.

**Scope.** This is a laboratory self-test. It changes no profile, vector,
admission rule or score. An ordinary merge may intentionally collapse
independently imported actions. Report that path separately from a restore
that promises to retain every original reference.

## Run the check

Run `node --test test/restore-history.test.mjs` from the repository root.
The [tests](../test/restore-history.test.mjs) use synthetic records and
include an unchanged balance with an incorrect parent.

For an adapter, export a controlled BRC-38 dataset before copying. Reopen
the destination in a new process or connection and export it independently.
Pass each UTF-8 JSON document as a byte array to
[`compareRestoreHistory`](../src/restore-history.mjs), source first. Do not
reconstruct the destination from the source. Retain the path, fixture,
provider versions and outcome separately for each attempt.

Use a single identity with completed deposits, distinct action references,
linked proofs and unspent outputs. At least one output must have two
possible parent actions with the same transaction ID. Use at most 4,096
rows per checked table and 8 MiB per document. Provider-local numeric IDs
may change. Each output must still belong to the original action reference.

- **BLOCKED** means the source cannot exercise this check or the destination
  observation is missing.
- **FAIL** means the supplied destination is malformed or disagrees with
  the source on a checked relationship.
- **PASS** establishes the compared relationships for this fixture.
  Verify spendability, proof validity and completeness of other tables
  independently. The checker returns no wallet records.
