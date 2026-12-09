# Fubon and HNCB labels, and bill payments in Spending

Status: accepted

Amends [ADR 0011](./0011-orthogonal-transaction-taxonomy-and-enrichment.md) and [ADR 0140](./0140-bank-kind-rules-read-labels-and-payload-text-not-payload-keys.md).

Fubon and HNCB write fixed labels on deposit rows that the bank Kind classifier did not know. A shape-only reading of one real ledger found 111 such rows. Each fell back to `purchase` or `receipt`, so transfers counted in Spending as purchases and incoming transfers read as unexplained receipts.

**Fubon's and HNCB's fixed labels give a Kind, by the account's Institution and in one direction.** They are read whole, like 手機換匯 ([ADR 0140](./0140-bank-kind-rules-read-labels-and-payload-text-not-payload-keys.md)). The label is compared after NFKC normalization and without whitespace, so Fubon's full-width ＣＤ轉收 and HNCB's spaced 繳 費 match. A label in the other direction, at another bank, or with more words gets no rule from this table.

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

Fubon's card-bill grammar, such as 行動繳費·台新信用卡款, still decides first, so a Fubon 繳費 line that names a card payment stays `payment.credit_card`. A label whose text also names a more specific move keeps the Kind the keyword rules give it. A bill label whose note says 卡費 stays a card payment, and a transfer label whose note says 本人帳戶 stays an own-account transfer.

**A transfer to someone else stays out of Spending and counts in Cash flow as 轉帳支出.** A transfer has no merchant or item. Money moved is often spent later from another account or wallet, so counting it at the transfer would count it twice. A generic transfer label also cannot tell rent from a move to the person's own account ([ADR 0011](./0011-orthogonal-transaction-taxonomy-and-enrichment.md)). Cash flow keeps it as real flow, a weak transfer Kind ([ADR 0137](./0137-cash-flow-pairs-transfers-across-sources-at-the-report-level.md)). An own-account number match ([ADR 0171](./0171-matched-evidence-proves-a-card-bill-payment-or-an-own-account-transfer.md)) or a confirmed Cash-flow transfer link can still take it out.

**A bill payment counts in Spending.** ADR 0011's evidence-ordered fallbacks amendment says ordinary outflows reach Spending "without counting transfers, bill payments, withdrawals, or investment funding as purchases". The code has always counted `payment.bill` in Spending and as a Cash flow outflow, and no ADR recorded why. This decision records it. A bill for utilities, telecom, insurance or tax is real consumption, so `payment.bill` counts in Spending. ADR 0011's wording is corrected by this ADR. A `payment.bill` row takes any Personal Category, like a purchase, and shows as Unclassified until the person picks one.

**A card bill paid through a 繳費 label is the case that would count twice.** The Statement figure match ([ADR 0171](./0171-matched-evidence-proves-a-card-bill-payment-or-an-own-account-transfer.md)), Preview statements included, decides before the label and turns such a row into `payment.credit_card`.

The bank Kind producer `bank/deposit-kind-enrichment` v4 gains two outputs, `transfer` and `payment.bill`, with `bank-rule` evidence. They are added rows, so its published rows stay as they were, and an operational seed step adds them to an existing store. Rows captured earlier get their new Kind on the next store open through a new `kind-rederivation` entry.

## Considered options

- **Leave the labels unknown.** Rejected. 111 rows stayed misread as purchases and receipts.
- **Let transfers to others count in Spending.** Rejected. It mixes moves with consumption, and money spent later from the receiving account or wallet would count twice.
- **Exclude `payment.bill` from Spending, as ADR 0011's wording implied.** Rejected. Utilities, telecom, insurance and tax would vanish from Spending.

## Consequences

- About 47 Fubon and HNCB outflow rows leave Spending. Cash flow totals do not change, but these rows move from Unclassified purchases to 轉帳支出 or bill payments, and inflows move from receipts to 其他轉入.
- An HNCB 繳費 row that is really a card payment stays in Spending until a card statement proves it. That statement is a verified one, or a Preview one while Preview Features are on.
- Fubon's 主動儲值, 企網交易 and 代發 stay unread for now.
