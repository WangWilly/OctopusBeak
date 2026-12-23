# Cathay foreign rows are identified by their content

Status: accepted

Refines [ADR 0055](0055-revisable-payload-fields-continue-admitted-occurrences.md).

## Context

Each row of Cathay's foreign-currency statement carries a `sequenceNumber`. The App built the row's identity from the account, the currency and that number.

The number is the row's place in the returned list. When the list changes, the same number names another transaction. On 2026-12-23 the diagnostic of [ADR 0179](0179-an-occurrence-conflict-names-the-differing-fields-in-the-failure-diagnostic.md) showed a refused recapture that differed in amount, balance, direction, date, description and rate, all at once. The ledger was right to refuse it. Every later sync would have been refused too.

The response holds no other identifier. The foreign-currency scope never infers a withdrawal from absence, so a new key formula alone would leave every admitted transaction in place and add it a second time under its new key.

## Decision

**A row's key comes from its whole content.** The key is a digest of the date, amount, direction, balance, rate, description and memo. The nth row with the same digest in one response gets the suffix `#n`. The number is no longer read, and it is not in the payload.

**A route may declare `contentContinuity`.** It names the payload fields that recognize a row (`matchedBy`) and the fields that only repeat its key (`keyFields`). `cathay/foreign-currency/deposit/v1` declares the amount, balance, currency, direction and time as `matchedBy`, and `sourceKey` and `sequence` as `keyFields`.

On such a route, before a financial capture is persisted, the store pairs each row whose key it does not hold with an admitted occurrence of the same Source Subject that no captured row names. It pairs in two passes:

1. rows alike in every payload field except `keyFields`;
2. rows alike in every `matchedBy` field, among what is left.

A paired row takes over the admitted occurrence, collision and provider keys, the sequence, and the `keyFields`. The record, its financial fact and any supersession that names it are re-keyed together, as in ADR 0055.

**The ledger's rule for refusing a record does not change.** A pair from the first pass equals the stored record. A pair from the second pass differs in a text or a rate, so the ledger refuses it and names the field.

## Considered options

- **A Canonical Reset for this route ([ADR 0062](0062-credit-card-query-inventory-and-user-triggered-reset.md)).** Rejected. It makes the person delete the financial data of every source to repair one.
- **A new route or contract version.** Rejected. The admitted rows would stay under the old route and be counted twice.
- **A key without the texts and the rate, as for Yuanta's foreign rows.** Rejected. Two exchanges on one day can share their date, amount and balance when the money moves out in between. The second one would take the first one's key and be refused on every sync.
- **Only the first pass.** Rejected. A text the bank rewrote would add the transaction a second time without any failure.
- **Declare the texts revisable now.** Rejected until a run names the field, as in ADR 0179.

## Consequences

- Admitted transactions keep their identity, their edits and their history. No data is deleted.
- An admitted row keeps the old number in its payload. Its stored key is not a function of its content.
- If the bank rewrites a text or a rate, the sync of that account and currency is refused until the route declares the field revisable.
- Cathay's domestic rows also have the sequence number in their key. That route infers withdrawals from a complete range, so a renumbered list replaces the rows instead of being refused. This decision does not change it.
