# A Yuanta Trade minus sign must agree with the trade's action

Status: accepted

Settles issue #616. Builds on the [Yuanta Trade cost amendment](./0175-a-holding-shows-provider-cost-and-a-return-from-the-same-observation.md#accepted-amendment-yuanta-trade-cost) of ADR 0175, which explains why a trade row's parsed values must not change.

Yuanta Trade used to drop a leading minus sign from every amount it read, so `-1,234` was stored as `1234`. A holding now refuses a negative quantity, value or cost, and its sync fails validation with a message that names the field. A trade kept the magnitude it always had until a sync showed how Yuanta signs trade amounts.

The canonical model has no place for a sign. A trade stores its quantity and cash as unsigned magnitudes, and its action gives the direction (`investmentTransactionDirection`). So the question is which minus signs to accept, not whether to store them.

Each sync records, for each trade grid, how many rows of each direction hold a negative quantity or cash cell, and never a value ([how to print them](../agents/yuanta-trade-grid-columns.md)). One live sync showed the overseas convention. Its OverseaTrade grid had buy rows and sell rows, and no quantity or cash cell in either direction carried a minus sign. A buy's settlement amount was printed positive. Every other trade grid had no rows, so the domestic convention is not yet observed.

## Decision

**A trade stores the magnitude, as before.** No row that passes today changes its amounts, record key, occurrence fingerprint or occurrence key. A changed fingerprint changes the occurrence key, and every later sync that covers the row would fail with "A complete occurrence group cannot lose members" (ADR 0175).

**A minus sign is accepted only when it repeats the direction the action already gives.**

- The cash cell is the settlement amount, or the gross amount when the row has no settlement amount. A minus on cash agrees with an action whose direction is outflow, which is a buy or a corporate action out. A minus on the cash of a sell, a corporate action in or a dividend is refused.
- A minus on quantity agrees with an action that takes units out of the position, which is a sell or a corporate action out. A minus on the quantity of a buy, a corporate action in or a dividend is refused.

The cash direction comes from `investmentTransactionDirection`. The quantity direction comes from a table in the workflow keyed by the action. Neither reads the provider's text beyond the action label the mapper already admits.

**A contradicting minus fails the capture.** The sync fails validation with a message that names the field and the action, such as "Yuanta Trade trade cash is negative for a sell.", and stages nothing. A row whose action the mapper does not admit fails as it did before.

## Considered options

- **Refuse every minus sign.** Rejected. The overseas grid prints none, but no sync has shown the domestic convention. If a domestic grid prints a buy's settlement as negative, every sync would fail, though that sign says nothing the action does not.
- **Keep the sign.** Rejected. Canonical amounts are magnitudes whose direction comes from elsewhere (see "Transaction amount" in [CONTEXT.md](../../CONTEXT.md)), so a stored sign has nowhere to go. Changing the stored value would also change the occurrence fingerprint of rows that pass today.
- **Accept a minus that agrees with the action and refuse one that contradicts it.** Chosen. It admits both conventions, unsigned and signed by direction, and refuses only a sign that says the opposite of the action. A contradicting sign is the one case where the stored direction could be wrong.

## Consequences

- A sync with a trade row whose minus sign contradicts its action fails validation. Before, it stored the magnitude under the action's direction.
- Every trade row that passed before still passes with the same amounts and keys. A check pins a representative capture that includes a buy's negative cash and a sell's negative quantity.
- The sign counts stay in each sync's `source-structure-recorded` event as a diagnostic. They show whether a domestic trade grid signs its amounts once one has rows.
