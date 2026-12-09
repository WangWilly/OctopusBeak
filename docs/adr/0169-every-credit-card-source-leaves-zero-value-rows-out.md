# Every credit-card source leaves zero-value rows out

Status: accepted; extends [ADR 0168](0168-e-sun-leaves-zero-value-card-rows-out-of-its-capture.md) from E.SUN to every credit-card source

[ADR 0168](0168-e-sun-leaves-zero-value-card-rows-out-of-its-capture.md) let E.SUN leave out a card row whose TWD amount is exactly zero, such as a USD 0.01 card-verification charge, and deferred the other banks. The other credit-card sources still failed on such a row, or let it change how the other rows were read. The maintainer decided that every credit-card source follows the same rule.

## Decision

A card row whose amount is exactly zero moves no money and has no Transaction Direction. Every credit-card source leaves it out and keeps the rest of its collection.

- The row's other fields get the same checks as any row's. An unsupported date, currency, card, status, period, or description still fails the product, and so does a malformed amount.
- A left-out row lists no card, opens no currency account, and is not sign evidence for a direction rule.
- Where a source counts its rows, the count still includes the left-out row, so a missing real row is still caught.
  - E.SUN records one `zeroValueRowCount` (ADR 0168).
  - Fubon and Yuanta record `zeroValueRowCounts`, one per statement grid in grid order. Admission holds each grid's count to that grid's own records plus its own zero-value rows, so a row counted against another period fails even when the totals match. Their stored page row count is the grid's count minus that grid's zero-value rows. The page metadata keeps the source's own count.
  - SinoPac's `SubTotal.Count` and CTBC's `totalRow` still count zero rows.
- The preview store keeps refusing a zero purchase. Sources drop zero rows before they write.

The sources covered are:
- the verified captures: E.SUN, Fubon, and Yuanta;
- the attached and preview collections: HNCB, SinoPac, Cathay, CTBC, First Bank, Mega, and Taishin.

SKBank reads no card transactions.

## Consequences

- No contract version changes. A capture without a zero-value row commits exactly what it did before; the Fubon and Yuanta commit goldens are unchanged. Before this decision, a zero-value row failed the capture in most sources. In SinoPac it set every posted direction to unknown and opened an empty account for a currency with only zero-value rows. In Taishin it still listed its card and opened its currency's account, and Cathay skipped it without reading its date.
- A First Bank statement still takes its card from its first row with a card number, even when that row is zero. That card belongs to the statement, not to the row.
- A collection whose only rows are zero-value fails or reports no data, as a collection with no rows does, although a source may name a different rule in its error.
- A row stored by an earlier sync that later appears with a zero amount is left out, so it counts as a row the source no longer lists.
