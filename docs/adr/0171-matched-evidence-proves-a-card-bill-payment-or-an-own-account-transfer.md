# Matched evidence proves a card bill payment or an own-account transfer

Status: accepted

Amends [ADR 0047](./0047-preview-sources-outside-canonical-admission.md) for Preview card statements.

A deposit outflow with an opaque description keeps the `purchase` fallback. Cash flow counts it as an outflow and Spending lists it as a bank-only purchase, even when it paid a card bill or moved money to another of the person's accounts. A Cash-flow transfer link ([ADR 0137](./0137-cash-flow-pairs-transfers-across-sources-at-the-report-level.md)) can take it out of Cash flow, but only after the person confirms it, and it never reaches Spending. The card bill payment then counts twice in Spending, once as the debit and again as the card's purchases.

all-set-tw, a comparable project, excludes such rows automatically from amount and date alone. A same-amount pair within a few days, with no other candidate, counts as an own-account transfer. ADR 0137 rejected that, because similarity alone would establish a financial association. This decision keeps that rule and adds evidence that is stronger than similarity.

**Matched evidence sets the Kind, so Spending and Cash flow agree.** Each match below is Transaction kind derivation evidence. A Statement figure match keeps the precedence the statement relation already has: like a loan repayment relation, it decides before the row's bank label. A counterparty number match applies only to a row that no other evidence decides, so a bank label such as 交割股款 or a relation keeps its more specific Kind. A match needs exactly one candidate. With two or more, the row keeps its Kind and stays a candidate for the person.

**A Statement figure proves a card bill payment.** The Kind producer already gives `payment.credit_card` to a deposit outflow whose exact amount and currency equal the latest revision's total of one Credit Card Billing Statement, dated from its issue date through its due date. The minimum payment now matches the same way. The total and the minimum of every Statement form one candidate set, so a debit that equals one Statement's minimum and another's total matches neither. No other partial amount is evidence. The rule now also runs before Cathay's description classifier, which returned first, so a Cathay debit could never match.

**A Preview card statement takes part in the same match.** A Preview statement that reports its closing date, or its cycle end, matches from that date through its due date. Its statement amount and its minimum payment join the candidate set. Its paid amount does not, because it can be the sum of several payments. A statement without a closing date or cycle end, such as Mega's billing-month statement, is never evidence: a window guessed from the due date would make the uniqueness test meaningless. The Kind records that its evidence came from Preview Financial Data, and the transaction detail says so. The figures the totals count remain canonical, so the totals carry no preview marker ([ADR 0091](./0091-one-provenance-marks-every-financial-figure.md)). Turning Preview Features off removes this evidence with the rest of the preview data, and the affected rows return to their fallback Kind.

This is the one place Preview Financial Data enters classification. The other reasons ADR 0047 keeps it out still hold. A Preview source's direction and identity are its least reliable parts, and this match reads neither. A statement amount and its due date are what a statement page shows most plainly, and an exact, unique amount in the window is hard to hit by accident.

**A complete counterparty account number proves an own-account transfer.** A deposit row can carry the other party's account number in its description, as Fubon's 附註 and SinoPac's description do. When the number, after the source's own normalization contract, equals the account number of another of the person's connected deposit accounts, the row is `transfer.internal`. A masked or partial number is never evidence, as [Transaction counterparty account evidence](../../CONTEXT.md) already requires. Each source declares its own normalization, such as the leading zeros Fubon pads to sixteen digits, rather than one general rule. The named account is then searched for its counterpart. If exactly one transaction there, at most 3 days away, has the same amount and currency and the opposite direction, it also becomes `transfer.internal`. If several do, none changes.

Fees need no rule. Every source observed so far books an interbank fee as its own row, so an outflow and an inflow of one transfer carry the same amount.

## Considered options

- **Exclude a unique same-amount pair automatically, as all-set-tw does.** Rejected. A rent payment and an unrelated incoming transfer of the same amount in the same week would both disappear from the totals, and the person would not notice.
- **Keep matches at the report level as Cash-flow transfer links.** Rejected. Spending never reads those links, so a card bill payment would still count there twice.
- **Use the last four digits of a masked account.** Rejected. No connected source shows one on a transfer row, and four digits cannot identify an account.
- **Match transfers whose amounts differ by a fee.** Rejected. No source merges a fee into its transfer row, so the rule would only add room for a wrong match.
- **Leave Preview statements out.** Rejected. A Preview-only card would then keep every opaque payment in Spending, because the person can neither link it (Preview transactions are outside pairing) nor set its Kind.
- **Use a Preview statement's paid amount, or a window guessed from its due date.** Rejected for the reasons above.

## Consequences

- A rent payment that happens to equal a card's total or minimum inside the statement window reads as a card bill payment. [ADR 0172](./0172-a-person-may-reject-matched-kind-evidence.md) lets the person reject that match.
- A Preview statement change, or Preview Features being turned off, changes canonical Kinds. The Kind refresh must run when Preview statements change, not only after a canonical commit. Such a refresh records a derived projection commit for each Kind it changes. A Preview write still never writes a canonical fact, a Source Capture or the source contract catalog, which is what ADR 0047 protects.
- Visibility, not only the Preview Features setting, decides which Preview statements take part. A Preview product that a verified source covers is hidden, so it is never a second candidate beside the canonical statement.
- Each source that exposes a counterparty account number needs its own normalization contract before its numbers are evidence. Fubon and SinoPac come first, because only they show complete numbers in practice.
