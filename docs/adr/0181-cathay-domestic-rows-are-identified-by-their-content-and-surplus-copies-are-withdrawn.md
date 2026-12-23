# Cathay domestic rows are identified by their content and surplus copies are withdrawn

Status: accepted

Applies [ADR 0180](0180-cathay-foreign-rows-are-identified-by-their-content.md) to Cathay's domestic route. Refines [ADR 0126](0126-cathay-stages-through-the-deposit-step.md) on the row's identity, and [ADR 0008](0008-source-scoped-lineage-and-strict-canonical-admission.md) on when a source assertion may be withdrawn.

## Context

Cathay's `sequenceNumber` is a row's place in the returned list. The domestic occurrence key contained it. After the list shifted, the same transaction arrived under a new key and was admitted again.

The foreign-currency route refused such a capture. The domestic route did not, because its key also contained the payload, so a new place gave a new key and no conflict. It withdraws a missing row only when an earlier capture had the same start and end date. The collection period ends today, so that holds only for a second sync on the same day. A sync on another day left the earlier copies in place, and every total that counts the account counted them.

A copy can be older than the current collection period. The bank no longer lists it, so its absence from a capture proves nothing.

## Decision

**A row's key comes from its transaction time, amount, direction and balance.** The nth row with the same values in one response is the nth such transaction. The place in the list still has to be unique within a response, but it is no longer in the key or the payload.

**The description and the accounting date are not in the key.** They are revisable payload fields ([ADR 0055](0055-revisable-payload-fields-continue-admitted-occurrences.md)), so one the bank rewrites revises the transaction. The transaction time is exact to the second and the balance follows every transaction, so the four fields identify the row without them.

**The route declares `contentContinuity`.** It matches by the same four fields. They hold the transaction date, so a match needs no check against the capture's range. A row therefore continues the transaction it was admitted under, whatever its old place was. A stored payload without one of the four fields is never recognized. The stored sequence is the row's own in each capture, because two rows admitted by different captures may have had the same place.

**A row stored before ADR 0126 is recognized too.** Its accounting date had another field name, `accountDate`, and its transaction was identified by the place alone. The store therefore finds an occurrence's transaction by the record linked to it last, not by its key. A row that continues such a transaction keeps the transaction's old identity.

**The next commit withdraws the surplus copies.** On a route with `contentContinuity` that may infer withdrawals, the store groups the supported transactions of the account by the matched fields. ADR 0005 reconciles alike rows as a multiset, so a group is as many transactions as the most any one capture of the account ever listed together. That count includes transactions withdrawn since, so a cleanup does not lower it for the next one. The store withdraws the rest. The proof is what the captures listed together, not absence, so it also holds for a copy older than the current range.

**The copy to keep is chosen in this order:** one a person edited, one the source still supports, one whose edits still stand, the one admitted first. A row of the capture continues that copy, even where another copy has the description the bank gives now. If one response lists several alike rows, each continues the kept transaction that has its description, if there is one. This holds for transactions this version meets for the first time. Two rows that differ only in their description and that were stored before ADR 0126, or already under the new key, continue in list order. If the bank swaps them, a note can end up beside the other description. The number of transactions and their total stay right.

**The cleanup itself does not lose an edit.** An edit is a note, tag or category, a decision on an invoice link or a transfer, or a rejected match. A copy with edits is withdrawn only if a copy that stays has the same ones. A split category or a transfer decision is never the same as another. A note, tag, category or rejection the person took back does not protect a copy. A revoked link decision does, because the App does not link that pair again by itself.

**The commit that withdraws copies derives every Kind again.** Two copies leave a transfer's other side ambiguous. Without a copy the match can hold, for a transaction of any date.

A withdrawal is the `withdrawn` transition the store already uses. The transaction leaves the current projection. Its revisions, records and assertions stay.

## Considered options

- **A Canonical Reset.** Rejected for the reason in ADR 0180.
- **Withdraw every admitted row inside the range that the capture lacks.** Rejected. One wrong empty response would withdraw a year of transactions, and it would not reach the copies older than the range.
- **A repair step when the App starts.** Rejected. The commit already holds the account's rows, and a withdrawal needs a capture as its provenance.
- **Hide the copies in the reports.** Rejected. Every reader would need the rule, and the ledger would still hold two transactions for one.
- **Refuse a rewritten description, as the foreign-currency route does.** Rejected. The route accepted one before, and the four fields identify the row without it.

## Consequences

- The next Cathay domestic sync removes the copies from every total. Past reports read at an earlier knowledge point still show them.
- If a person edited more copies of one transaction than there are real ones, and edited them differently, those copies stay visible.
- A second sync with the same start and end date still withdraws what the earlier one listed under another key, edited or not. This was so before. It matters on the day of the upgrade: if two copies have different edits and the older version already synced that day, only one of them stays. If just one copy has edits, that one stays or comes back.
- The first sync stores each listed row once more, because its sequence was its place. Later syncs reuse that record.
- A balance or transaction time the bank restates gives the row a new identity. It is added beside the old one, unless both syncs had the same start and end date. This was so before.
- A real transaction can be withdrawn in one rare case. All of these must be true: two payments are alike in second, amount, direction and description, a version before ADR 0126 stored them, the list shifted and then shifted back, a person cleaned up the app data afterwards, and the first sync of this version no longer covers their dates. Its history stays in the ledger.
- An App version older than this one adds the rows again under their places. The next sync with this version withdraws those copies, unless the person edited one.
