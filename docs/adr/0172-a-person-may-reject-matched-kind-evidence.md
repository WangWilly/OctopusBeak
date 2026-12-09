# A person may reject matched Kind evidence

Status: accepted

Amends [ADR 0138](./0138-investment-and-loan-accounts-decide-their-own-cash-flow.md), which states that a person cannot set a Kind.

[ADR 0171](./0171-matched-evidence-proves-a-card-bill-payment-or-an-own-account-transfer.md) lets a match decide a Kind without the person. A Statement figure match or an own-account number match can be wrong. A rent payment by transfer can equal a card's minimum payment inside the statement window. The row then leaves Cash flow and Spending, and nothing on the page says why. The person also has no way to put it back, because no one can set a Kind.

**Every transaction that a total leaves out states why in its detail.** The detail names the evidence in plain words: the bank's own label, such as 手機換匯; the Statement figure it equals, such as 「金額等於玉山 11 月帳單的應繳總額」; the account a counterparty number names, shown by its mask; the matched transfer that the person confirmed; or the Preview statement a match used. This covers every kind of evidence, not only the new matches. "Every number is traceable" applies to an amount a total leaves out as much as to one it counts.

**A person may reject one match on one transaction.** A Match evidence rejection is a User Assertion that a Statement figure match, an own-account number match, or the counterpart that such a match chose does not hold for that transaction. The transaction then takes the Kind its remaining evidence gives: its bank label's, or the direction fallback. It counts again wherever that Kind counts, and the same match never applies to it again unless the person withdraws the rejection. Rejecting the counterpart a number match chose leaves the row that carries the number as it is.

**A rejection holds for the transaction, not for one Statement or one pairing.** Rejecting a Statement figure match means that no Statement figure, canonical or Preview, proves that transaction a card bill payment until the person withdraws the rejection: not the figure it matched, another card's, or a later Statement's. Rejecting an own-account number match, or the counterpart one chose, means that transaction is neither a row whose note names an account nor any row's counterpart until the person withdraws it. A withdrawal makes the transaction eligible again; it does not restore a particular pairing. A naming row that chose another counterpart in the meantime may then have two candidates and choose neither.

**A rejection removes evidence. It never sets a Kind.** A bank's fixed label and a provider-verified grammar are facts about the row, not matches, and cannot be rejected. The person cannot choose a Kind, so a Kind still comes only from evidence. A rejection is stored and revoked like other User Assertions, and it survives a re-sync of the same transaction.

## Considered options

- **Let the person set any Kind.** Rejected. Every report reads the Kind, and a free choice would let one click decide what a figure means without evidence.
- **Allow no correction.** Rejected. Automatic matches must be safe to be wrong, or they cannot run without the person.
- **Let the person reject label evidence too.** Rejected. A bank's label is the source's own statement about the row, not an inference that can collide.

## Consequences

- The transaction detail gains an evidence line for every not-counted row, and a reject action beside a match.
- Kind derivation reads rejections before it applies a match, so a rejection takes effect on the next refresh without a re-sync.
