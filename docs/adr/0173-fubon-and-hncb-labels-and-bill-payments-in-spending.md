# Fubon and HNCB labels, and bill payments in Spending

Status: accepted

Amends [ADR 0011](./0011-orthogonal-transaction-taxonomy-and-enrichment.md), [ADR 0137](./0137-cash-flow-pairs-transfers-across-sources-at-the-report-level.md) and [ADR 0140](./0140-bank-kind-rules-read-labels-and-payload-text-not-payload-keys.md).

Fubon and HNCB write fixed labels on deposit rows that the bank Kind classifier did not know. A shape-only reading of one real ledger found 111 such rows. Each fell back to `purchase` or `receipt`, so transfers counted in Spending as purchases and incoming transfers read as unexplained receipts.

**Fubon's and HNCB's fixed labels refine a fallback or a weak transfer, by the account's Institution and in one direction.** They are read whole, like 手機換匯 ([ADR 0140](./0140-bank-kind-rules-read-labels-and-payload-text-not-payload-keys.md)). The label is compared after NFKC normalization and without whitespace, so Fubon's full-width ＣＤ轉收 and HNCB's spaced 繳 費 match. A label in the other direction, at another bank, or with more words gets no rule from this table. The table applies last. Every other bank rule reads the row first, in its usual order, and the label replaces only the result `purchase`, `receipt`, `transfer.external` or a bare `transfer`.

| Institution | Label | Direction | Kind |
|---|---|---|---|
| Fubon | 行動跨轉 | outflow | `transfer.external` |
| Fubon | CD轉收 | inflow | `transfer.external` |
| Fubon | 匯入款 | inflow | `transfer.external` |
| Fubon | 轉支 | outflow | `transfer` |
| Fubon | 繳費 | outflow | `payment.bill` |
| HNCB | 繳費 | outflow | `payment.bill` |
| HNCB | 線上繳 | outflow | `payment.bill` |
| HNCB | 網路轉 | either | `transfer` |

So any grammar, label or keyword that already decides the row keeps its Kind. Fubon's card-bill grammar, such as 行動繳費·台新信用卡款, stays `payment.credit_card`. A 行動跨轉 whose note says 房貸 stays `payment.loan`, a 繳費 whose note says 綜所稅 stays `tax.payment`, a 匯入款 whose note says 薪資 stays salary income, and a transfer label whose note says 本人帳戶 stays an own-account transfer. A relation or a match decides before any description rule, so it keeps its Kind too. A 繳費 whose note says 跨行 is the one keyword result a label replaces, since that keyword gives only a weak transfer.

**A transfer to someone else stays out of Spending and counts in Cash flow as 轉帳支出.** A transfer has no merchant or item. Money moved is often spent later from another account or wallet, so counting it at the transfer would count it twice. A generic transfer label also cannot tell rent from a move to the person's own account ([ADR 0011](./0011-orthogonal-transaction-taxonomy-and-enrichment.md)). Cash flow keeps it as real flow, a weak transfer Kind ([ADR 0137](./0137-cash-flow-pairs-transfers-across-sources-at-the-report-level.md)). An own-account number match ([ADR 0171](./0171-matched-evidence-proves-a-card-bill-payment-or-an-own-account-transfer.md)) or a confirmed Cash-flow transfer link can still take it out.

**A bill payment counts in Spending.** ADR 0011's evidence-ordered fallbacks amendment says ordinary outflows reach Spending "without counting transfers, bill payments, withdrawals, or investment funding as purchases". The code has always counted `payment.bill` in Spending and as a Cash flow outflow, and no ADR recorded why. This decision records it. A bill for utilities, telecom, insurance or tax is real consumption, so `payment.bill` counts in Spending. ADR 0011's wording is corrected by this ADR. A `payment.bill` row takes any Personal Category, like a purchase, and shows as Unclassified until the person picks one.

**A bill label is weak in Cash flow, like a transfer keyword.** A card bill paid through a 繳費 label is the case that would count twice, and 繳費 alone cannot tell it from a utility bill. The Statement figure match ([ADR 0171](./0171-matched-evidence-proves-a-card-bill-payment-or-an-own-account-transfer.md)), Preview statements included, decides before the label and turns such a row into `payment.credit_card` when the amount equals a Statement figure. A partial payment equals none. So a bank rule's `payment.bill` is weak, as `transfer.external` and a bare `transfer` are ([ADR 0137](./0137-cash-flow-pairs-transfers-across-sources-at-the-report-level.md)). A confirmed Cash-flow transfer link to the card's `payment.credit_card` credit then takes it out of Cash flow ([ADR 0170](./0170-a-confirmed-card-bill-payment-link-excludes-its-fallback-side.md)). A `payment.bill` that a source states itself stays evidence. Spending does not read the basis, so a link changes nothing there.

The bank Kind producer `bank/deposit-kind-enrichment` v4 gains two outputs, `transfer` and `payment.bill`, with `bank-rule` evidence. They are added rows, so its published rows stay as they were, and an operational seed step adds them to an existing store. Rows captured earlier get their new Kind on the next store open through a new `kind-rederivation` entry.

## Considered options

- **Leave the labels unknown.** Rejected. 111 rows stayed misread as purchases and receipts.
- **Let transfers to others count in Spending.** Rejected. It mixes moves with consumption, and money spent later from the receiving account or wallet would count twice.
- **Exclude `payment.bill` from Spending, as ADR 0011's wording implied.** Rejected. Utilities, telecom, insurance and tax would vanish from Spending.

## Consequences

- About 47 Fubon and HNCB outflow rows leave Spending. For the observed rows, Cash flow totals are unchanged. In general a relabelled row only moves between counted groups, from Unclassified purchases to 轉帳支出 or bill payments and from receipts to 其他轉入, unless a confirmed link excludes it.
- An HNCB 繳費 row that is really a card payment stays in Spending until a card statement proves it. That statement is a verified one, or a Preview one while Preview Features are on. A confirmed link to the card's payment credit takes it out of Cash flow only.
- Fubon's 主動儲值, 企網交易 and 代發 stay unread for now.
