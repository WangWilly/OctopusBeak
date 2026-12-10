# A Yuanta Trade minus sign must agree with the trade's action

Status: accepted

Settles issue #616. Builds on the [Yuanta Trade cost amendment](./0175-a-holding-shows-provider-cost-and-a-return-from-the-same-observation.md#accepted-amendment-yuanta-trade-cost) of ADR 0175, which explains why a trade row's parsed values must not change.

Yuanta Trade used to drop a leading minus sign from every amount it read, so `-1,234` was stored as `1234`. A holding now refuses a negative quantity, value or cost, and its sync fails validation with a message that names the field. A trade kept the magnitude it always had until a sync showed how Yuanta signs trade amounts.

The canonical model has no place for a sign. A trade stores its quantity and cash as unsigned magnitudes, and its action gives the direction (`investmentTransactionDirection`). So the question is which minus signs to accept, not whether to store them.

Each sync records, for each trade grid, how many rows of each direction hold a negative quantity or cash cell, and never a value ([how to print them](../agents/yuanta-trade-grid-columns.md)). A live sync showed the overseas convention: Yuanta prints overseas trade quantities and cash without a sign in either direction, so a buy's settlement amount is positive. The domestic convention has not been observed yet.

## Decision

**A trade stores the magnitude, as before.** Every row whose sign agrees with its action, and every unsigned row, keeps the amounts, record key, occurrence fingerprint and occurrence key it had before. A changed fingerprint changes the occurrence key, and every later sync that covers the row would fail with "A complete occurrence group cannot lose members" (ADR 0175).

**A minus sign is accepted only when it repeats the direction the action already gives.**

- The cash cell is the settlement amount, or the gross amount when the row has no settlement amount. A minus on cash agrees with an action whose direction is outflow, which is a buy or a corporate action out. A minus on the cash of a sell, a corporate action in or a dividend is refused.
- A minus on quantity agrees with an action that takes units out of the position, which is a sell or a corporate action out. A minus on the quantity of a buy, a corporate action in or a dividend is refused.

The cash direction comes from `investmentTransactionDirection`. The quantity direction comes from a table in the workflow keyed by the action. Neither reads the provider's text beyond the action label the mapper already admits.

**A contradicting minus fails the capture.** The sync fails validation with a message that names the field and the action, such as "Yuanta Trade trade cash is negative for a sell.", and stages nothing. A row whose action the mapper does not admit fails as it did before.

**This refuses one real case.** A sell whose minimum fee is larger than its gross amount, such as a very small odd-lot (零股) sell, has a net settlement that really is negative. Every sync whose range covers that trade fails with "Yuanta Trade trade cash is negative for a sell.", and the person cannot fix it. The rule still refuses it, because the canonical model cannot represent a sell whose cash flows out. Storing the magnitude as an inflow states the wrong direction, and storing zero invents a value. Refusing follows the fail-closed principle in [PRODUCT.md](../../PRODUCT.md). A corporate action in that charges cash is the same case, if a domestic grid prints its cash with a minus. Supporting either needs a change to the canonical model, tracked in issue #621.

## Considered options

- **Refuse every minus sign.** Rejected. The overseas grid prints none, but no sync has shown the domestic convention. If a domestic grid prints a buy's settlement as negative, every sync would fail, though that sign says nothing the action does not.
- **Keep the sign.** Rejected. Canonical amounts are magnitudes whose direction comes from elsewhere (see "Transaction amount" in [CONTEXT.md](../../CONTEXT.md)), so a stored sign has nowhere to go. Changing the stored value would also change the occurrence fingerprint of rows already stored.
- **Accept a minus that agrees with the action and refuse one that contradicts it.** Chosen. It admits both conventions, unsigned and signed by direction, and refuses only a sign that says the opposite of the action. A contradicting sign is the one case where the stored direction would be wrong, whether the row is an error or a real trade the model cannot represent yet.

## Consequences

- A sync with a trade row whose minus sign contradicts its action fails validation. Before, it stored the magnitude under the action's direction.
- A sell whose net settlement is truly negative fails every sync that covers it until issue #621 changes the model.
- Every row whose sign agrees with its action, and every unsigned row, keeps the amounts, keys and fingerprints it had before. A check pins a representative capture that includes a buy's negative cash and a sell's negative quantity.
- The sign counts stay in each sync's `source-structure-recorded` event as a diagnostic. They show whether a domestic trade grid signs its amounts once one has rows.
