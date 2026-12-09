# A confirmed card bill payment link excludes its fallback side

Status: accepted

Amends [ADR 0137](./0137-cash-flow-pairs-transfers-across-sources-at-the-report-level.md).

ADR 0137 lets a confirmed Cash-flow transfer link take a weak or fallback side out of inflow and outflow only when the counterpart is also weak or fallback, or carries an evidence-backed `transfer.internal`. Any other evidence-backed Kind on the counterpart keeps the weak side counted. Its reason was that a link cannot tell whether a `payment.credit_card` side is on the card.

That rule ignores the person's confirmation in the two cases a card bill payment produces:

- **The bank debit is opaque.** A Cathay debit of 12,345 reads only as a number, so it keeps the `purchase` fallback. The card credit reads 網路繳款 and carries an evidence-backed `payment.credit_card`. The person confirms the pair, and the debit still counts as spending.
- **The card credit is opaque.** A bank debit reads 繳費·信用卡款 and carries an evidence-backed `payment.credit_card`. The card credit has no description, so it keeps the `refund` fallback by direction and sits in the unresolved bucket. The person confirms the pair, and the credit stays unresolved.

The account types answer the question ADR 0137 said a link cannot. A bill payment moves money from a deposit account to a credit-card account.

**A confirmed or manual link between a deposit account and a credit-card account excludes its weak or fallback side when the other side carries an evidence-backed `payment.credit_card`.** The deposit side is the debit and the credit-card side is the payment credit. An evidence-backed `payment.credit_card` on either side proves the move for the other, as an evidence-backed `transfer.internal` already does. Every other evidence-backed Kind still decides its own side and keeps the link from excluding the other.

**When evidence-backed sides compete, reported times choose the pair.** ADR 0137 links two evidence-backed sides only when that pair is each side's only candidate. When a side has several candidates, all of them stay candidates, and Cash flow lists the sides as unpaired. Both sides of such a pair are already out of inflow and outflow, so the choice changes no total. It decides only which two transactions show as one transfer. Among competing pairs whose sides both carry the same evidence-backed `transfer.internal` or `payment.credit_card`, Cash flow links the pair whose two reported times are closest, when no other competing pair is as close. A side reported only to the day has no time to compare, so it stays a candidate. A pair with a weak or fallback side is never linked by its time, and a side that also has a weak or fallback candidate is never decided by time, because that candidate may be its real counterpart. Times only rank such candidates for the person.

## Considered options

- **Keep the ADR 0137 rule.** Rejected. It silently overrides the person's confirmation in the only pairs a card bill payment creates.
- **Exclude the fallback side of any confirmed link.** Rejected for the reason ADR 0137 gives. An `income` or evidenced `purchase` side would let a confirmation erase a counted amount the evidence does not explain.
- **Link competing weak sides by time as well.** Rejected. Two same-amount moves close in time are similarity, and similarity alone only proposes a candidate.

## Consequences

- A wrong confirmation of a card bill payment can remove a real purchase from the totals. The person can revoke it, as with any confirmed link.
- A reported time now decides a display pairing. A source that changes its reported time can move which pair is linked, but never a total.
