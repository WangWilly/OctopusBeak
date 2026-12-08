# E.SUN leaves zero-value card rows out of its capture

Status: accepted; amends the completeness rule of [ADR 0031](0031-esun-redesigned-credit-card-capture.md). [ADR 0169](0169-every-credit-card-source-leaves-zero-value-rows-out.md) extends it to every credit-card source

E.SUN listed an unbilled USD 0.01 card-verification charge whose TWD amount rounds to `0`. A zero amount has no Transaction Direction, so the admission rejected the row. That rejection cancelled the whole credit-card capture, and every sync after that failed with `source-validation-failed`. [ADR 0035](0035-source-contract-catalog-and-rule-admission.md) requires an explicit decision before the completeness meaning of a contract in current use changes.

## Decision

A row whose TWD amount is exactly zero moves no money. E.SUN's `human-attested-v4` capture leaves it out and stays complete.

- The row's other fields are checked as an admitted row's are. An unsupported status, date, currency, card projection, foreign amount, or description still cancels the capture, and so does a malformed amount.
- The completeness evidence records `zeroValueRowCount`. A complete capture now has a captured row count equal to the admitted rows plus the left-out zero-value rows.
- A card whose only rows are zero-value is not listed in the capture.

## Considered options

- **Admit the row as a zero-amount transaction.** Not chosen. A Financial Transaction needs a direction, and a zero amount has none.
- **Keep cancelling the capture.** Not chosen. One row with no money effect would block every E.SUN card sync until the issuer drops it.
- **Change Fubon and Yuanta the same way.** Deferred. Their admissions still cancel on a zero-value row, and neither has met one.

## Consequences

- The contract version does not change. Before this decision, every capture with a zero-value row failed. A capture without one admits exactly the rows and identities it did before.
- The stored capture keeps the source's captured row count, but not `zeroValueRowCount`. A stored page can therefore hold fewer records than its captured row count.
