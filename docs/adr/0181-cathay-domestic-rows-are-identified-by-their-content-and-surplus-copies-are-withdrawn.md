# Cathay domestic rows are identified by their content and surplus copies are withdrawn

Status: accepted

Applies [ADR 0180](0180-cathay-foreign-rows-are-identified-by-their-content.md) to Cathay's domestic route. Refines [ADR 0126](0126-cathay-stages-through-the-deposit-step.md) on the row's identity, and [ADR 0008](0008-source-scoped-lineage-and-strict-canonical-admission.md) on when a source assertion may be withdrawn.

## Context

Cathay's `sequenceNumber` is a row's place in the returned list. The domestic occurrence key contained it. After the list shifted, the same transaction arrived under a new key and was admitted again.

The foreign-currency route refused such a capture. The domestic route did not, because its key also contained the payload, so a new place gave a new key and no conflict. It withdraws a missing row only when an earlier capture had the same start and end date. The collection period ends today, so that holds only for a second sync on the same day. A sync on another day left the earlier copies in place, and every total that counts the account counted them.

A copy can be older than the current collection period. The bank no longer lists it, so its absence from a capture proves nothing.

## Decision

**A row's key comes from its accounting date, transaction time, amount, direction and balance.** The nth row with the same values in one response is the nth such transaction. The place in the list still has to be unique within a response, but it is no longer in the key or the payload.

**The description is not in the key.** It is a revisable payload field ([ADR 0055](0055-revisable-payload-fields-continue-admitted-occurrences.md)), so a description the bank rewrites revises the transaction.

**The route declares `contentContinuity`.** It matches by the same five fields. They hold the date, so a match needs no check against the capture's range. A row therefore continues the transaction it was admitted under, whatever its old place was. A stored payload without one of the five fields is never recognized.

**The next commit withdraws the surplus copies.** On a route with `contentContinuity` that may infer withdrawals, the store groups the supported transactions of the account by the matched fields. ADR 0005 reconciles alike rows as a multiset, so a group is as many transactions as the most any one capture of the account ever listed together. The store withdraws the rest. The proof is what the captures listed together, not absence, so it also holds for a copy older than the current range.

**The copy to keep is chosen in this order:** the one a person edited, the one the source still supports, the one admitted first. A transaction a person edited is never withdrawn.

A withdrawal is the `withdrawn` transition the store already uses. The transaction leaves the current projection. Its revisions, records and assertions stay.

## Considered options

- **A Canonical Reset.** Rejected for the reason in ADR 0180.
- **Withdraw every admitted row inside the range that the capture lacks.** Rejected. One wrong empty response would withdraw a year of transactions, and it would not reach the copies older than the range.
- **A repair step when the App starts.** Rejected. The commit already holds the account's rows, and a withdrawal needs a capture as its provenance.
- **Hide the copies in the reports.** Rejected. Every reader would need the rule, and the ledger would still hold two transactions for one.
- **Refuse a rewritten description, as the foreign-currency route does.** Rejected. The route accepted one before, and the five fields identify the row without it.

## Consequences

- The next Cathay domestic sync removes the copies from every total. Past reports read at an earlier knowledge point still show them.
- If a person edited more copies of one transaction than there are real ones, those copies stay visible.
- A balance or date the bank restates gives the row a new identity. It is added beside the old one, unless both syncs had the same start and end date. This was so before.
- An App version older than this one adds the rows again under their places. The next sync with this version withdraws those copies.
