# A holding shows provider cost and a return from the same observation

Status: accepted

The holdings modal listed each position's units, price, value and share, but not what the person paid. Yuanta Fund's 投資明細 already reports a 投資金額 per lot beside its 不含息參考市值, and `investment_holding_observations` has had cost columns since the canonical baseline ([ADR 0004](0004-plaid-inspired-canonical-financial-model.md)). No source filled them, and no reader read them.

## Decision

**A holding's return comes from the cost and the value of one Holding observation.** The unrealized return excluding distributions is (value − cost) / cost, computed at display time from the cost and the value the same observation carries. Cost and value from different captures are never combined, and cost is never reconstructed from trades.

**Yuanta Fund is the first source.** Each lot carries its 投資金額 as `cost`, in the lot's 投資幣別. A fund's cost is the sum of its lots' costs, summed as its value is. A fund with a lot that reports no 投資金額, or whose lot costs are in more than one currency, has no cost. A malformed 投資金額 fails the capture, as a malformed value already does. Admission checks that a grouped holding's cost equals the sum of its lots' costs, and that a holding has a cost exactly when every lot carries one in a single currency.

**Every other source shows no cost.** Yuanta Trade keeps its capture as it is until a structure probe of a live page confirms its cost columns. TDCC securities and funds, Binance and MaiCoin report no cost, so their cost and return show 「—」. The MaiCoin adapter used to pass any `cost` field on a MAX account row to the holding. MAX returns no cost in that shape, so the adapter now drops it.

**Cost and return stay in the holding's own currency.** No rate is applied. The return is 「—」 when the cost is missing, is zero or negative, the value is awaited, or the cost and value are in different currencies. The page and the CSV round the return to 0.1%, half away from zero, and its sign follows the rounded value, so a return that rounds to zero reads 0.0% with no sign in both.

**The contract version does not change.** `yuanta-fund/investment/canonical-v1` stays the installed contract, so [ADR 0085](0085-opening-a-store-installs-newly-registered-contracts.md) has nothing to install. The route declares `cost` and `sourceLots[].cost` as revisable payload fields ([ADR 0055](0055-revisable-payload-fields-continue-admitted-occurrences.md)), as MaiCoin did for the fields it added in [ADR 0158](0158-the-max-commit-carries-row-type-state-and-twd-valuation.md). A holding record admitted before this decision has no cost in its payload. A same-day recapture repeats its record key, and without the declaration the store would refuse the new payload as `occurrence-conflict` and fail the whole Yuanta Fund commit. A revisable field name of the form `list[].member` names one member of every element of a top-level list. Declaring only each lot's cost keeps every other lot field under the occurrence comparison.

ADR 0055 kept investment routes from declaring revisable fields until their callers could translate a continued occurrence key. That restriction does not bite here. For every investment record, `recordEnvelope` in `investment.ts` derives the collision key one-to-one from the occurrence key, which is the record key. Continuation acts only when a collision key names a different admitted occurrence key, so for an investment record it never acts and never re-keys. The declaration only relaxes the comparison of payloads stored under the same key. Cost never feeds the holding record key, and a check asserts this.

## Considered options

- **Show the provider's reported return rate.** Rejected. Yuanta reports 不含息 and 含息 rates, and other providers define theirs differently or not at all. A rate the App computes from two traced figures means the same thing for every source.
- **Reconstruct cost from trade history.** Rejected. It needs a complete trade history from the first purchase, which most sources do not provide ([ADR 0084](0084-binance-declares-bounded-trade-history.md)). A reconstructed cost also could not cite the observation it describes.
- **Convert cost and return to TWD.** Rejected. A converted cost would depend on which day's rate is used. [ADR 0095](0095-the-ledger-picks-one-valuation-date.md) picks one valuation date for current values, and a cost paid on another day has no such date. The holding's own currency needs no rate.
- **Bump the contract version.** Rejected. The record key and its meaning do not change, and MaiCoin's added payload fields kept their contract (ADR 0158). A new version would also leave the old one installed in every store, since an installed contract is never removed (ADR 0085).
- **Declare all of `sourceLots` revisable.** Rejected. A recapture could then change a lot's units or value without the store noticing.

## Consequences

- Only captures made after this decision carry cost ([ADR 0008](0008-source-scoped-lineage-and-strict-canonical-admission.md)). An earlier observation is not rewritten, so its holding shows 「—」 until the next Yuanta Fund sync.
- The first sync after upgrade stores one new source record for each held fund whose record key repeats, because its payload gains `cost`. Later unchanged syncs store none.
- The holdings modal and its CSV export show a cost and an 未實現報酬率（不含息） column, using Yuanta's own wording for "excluding distributions". The return shows in neutral ink with its sign. DESIGN.md gives red to errors and destructive actions and green to complete states, and Taiwanese brokers use the opposite convention (紅漲綠跌), so colour would mislead either way. In a narrow window the return moves under the cost, so the table still fits without scrolling.
- Yuanta Trade follows once a live page confirms which column is its cost.
- TDCC, Binance and MaiCoin holdings show 「—」 for cost and return.
