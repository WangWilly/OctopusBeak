# An occurrence conflict names the differing fields in the failure diagnostic

Status: accepted

Extends the sanitized failure record of [ADR 0109](0109-a-failed-snapshot-check-names-itself-in-the-failure-diagnostic.md).

## Context

The ledger refuses a recollected record whose occurrence key it already holds when anything else about the record changed. The failure diagnostic says `occurrence-conflict` and points at the throw, but not at what changed.

Cathay's foreign-currency statements failed this way on 2026-12-23, twice. The two likely causes need opposite fixes. If the bank rewrote a text field, the route should declare that field revisable ([ADR 0055](0055-revisable-payload-fields-continue-admitted-occurrences.md)). If the bank gave the sequence number to another transaction, the number is not an identity and the route needs a new one. The diagnostic could not tell them apart.

## Decision

**The refusal carries the names of the differing fields.** `PGliteCanonicalSourceAdmissionError` gains an optional `conflictFields`: dotted paths into the record's payload, such as `sourcePayload.memo`, plus `providerKey` and `occurrenceGroup` for the two identities kept outside the payload. The ledger's rule for refusing a record does not change.

**The diagnostic keeps names, never values.** A node of the error chain gains `conflictFields`. A path is kept only if it is made of letters and dots and is at most 64 characters long, so a payload keyed by an account number cannot pass as a name. At most 16 paths are kept.

**An Error report does not carry it.** The report receiver refuses unknown keys on a chain node, and this field serves a developer's diagnosis.

## Considered options

- **Record the two payloads, or a masked form.** Rejected. ADR 0081 keeps source text out of every record.
- **Accept only a fixed set of names, as `responseCheck` does.** Rejected. Each source defines its own payload, so the set would have to list every field of every source.
- **Declare every Cathay text field revisable now.** Rejected until a run names the field. It would hide the failure without showing the cause.

## Consequences

- A conflict in a development run leaves a line such as `"conflictFields":["sourcePayload.memo"]`.
- The other `occurrence-conflict` refusals, such as a collision key held by another occurrence, still carry no fields.
