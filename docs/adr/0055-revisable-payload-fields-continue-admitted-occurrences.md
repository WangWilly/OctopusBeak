# Revisable payload fields continue admitted occurrences

Status: accepted

Refined by [ADR 0117](0117-fubon-loan-declares-its-revisable-payload-fields.md): the balance-observation restriction below applies to routes whose collision key can differ from their occurrence key.

Refined by [ADR 0158](0158-the-max-commit-carries-row-type-state-and-twd-valuation.md) and [ADR 0175](0175-a-holding-shows-provider-cost-and-a-return-from-the-same-observation.md): an investment route may declare revisable fields, because its collision key is derived one-to-one from its occurrence key, so continuation never re-keys a record.

Refined by [ADR 0180](0180-cathay-foreign-rows-are-identified-by-their-content.md): a route whose rows carry no identity of their own continues an admitted occurrence by the row's content.

## Context

Yuanta's domestic-deposit download has no provider transaction identifier. The contract builds each row's occurrence fingerprint from its composite fence (accounting date, transaction date and time, direction, amount, balance) plus its summary, note, and check number. The collision key is the composite fence with the group ordinal and carries no text.

Yuanta can rewrite a row's summary after the row is committed. On 2026-10-20 a fund dividend was collected with the summary `基金配息`. On 2026-10-21 the same row, identical in every other column, read `轉帳存入`. The recapture derived a new occurrence key under the old collision key, and the store refused it as `occurrence-conflict`. Every later run fails the whole domestic-deposit commit for that account until the row leaves the query window, about six months later.

[ADR 0008](0008-source-scoped-lineage-and-strict-canonical-admission.md) keeps admitted identity immutable and allows a Source Assertion to be revised only through contract-established stable claim identity. [ADR 0049](0049-fubon-deposit-account-identity-continuity-by-account-number.md) rejected re-keying admitted data because the App has no mechanism to rewrite it. The store already writes a new transaction revision when a recaptured fact changes, as long as the occurrence key matches.

## Decision

A source route may declare `revisablePayloadFields` in the closed route registry. These are compact payload fields the provider may rewrite after admission. `yuanta/domestic-deposit/human-attested-v2` declares `descriptionDigest`.

On such a route, before a financial capture is persisted, the store looks up each grouped record's collision key. It continues the admitted occurrence when all of the following hold:

- exactly one admitted occurrence key holds that collision key, and it differs from the record's key;
- the admitted occurrence has a group fingerprint;
- every admitted payload for that occurrence equals the record's payload once the revisable fields are removed.

Continuing an occurrence means the record, its financial fact, and any supersession that names it as successor take the admitted occurrence key and group fingerprint. A continued fact must be keyed by its occurrence (`sourceSequence` equals `sourceOccurrenceKey`); otherwise the commit fails as `occurrence-conflict`, because a separate sequence would open a second transaction. The occurrence-group checks then run against the continued identity. The financial fact's changed description creates the next transaction revision, and the prior source assertion is superseded. A recapture whose summary is unchanged adds no revision, and the summary may later change back.

Occurrence continuity compares admitted and recaptured payloads without the route's revisable fields. Every other field, including the note and check number, must still match exactly.

This refines ADR 0008's "contract-established stable claim identity" for these routes. The group collision key, which the contract derives from the row fence without revisable fields, becomes the stable claim identity. A continued source record stores the admitted occurrence key beside a payload that would now derive a different key, so the stored key is no longer a function of the stored content.

Only routes whose financial facts come from `deposit.ts` are supported. A route that also sends balance observations or matches commit results by its own occurrence keys, such as credit card and investment, must not declare revisable fields until those callers translate continued keys. Today both cases fail closed.

## Considered options

- **Remove the summary from the occurrence key and re-key committed rows.** Rejected. Re-keying rewrites admitted identity in place, which ADR 0008 rules out, and no migration mechanism exists.
- **A new identity epoch and a Contract Purge.** Rejected. Recollection loses history the provider no longer serves.
- **A collection-time continuity read, as in ADR 0049.** Rejected. The collision key the store already holds identifies the occurrence inside the commit transaction, so a separate RPC adds no evidence.
- **Hard-code the exception by record kind, like the Fubon loan payload.** Rejected. The registry is where a route's admission behavior is reviewed.

## Consequences

- A Yuanta row whose summary is rewritten keeps one transaction. Its revision history records each summary.
- A continued occurrence keeps the key derived from the first summary admitted for it.
- A rewrite of any undeclared field still fails closed as `occurrence-conflict`.
- A declared field must never feed the collision key. If it did, its change would make a new collision key and the record would not be continued; if a fence value such as the amount were declared, the guard would rest on the collision key alone.
- Other routes are unchanged until they declare revisable fields.
