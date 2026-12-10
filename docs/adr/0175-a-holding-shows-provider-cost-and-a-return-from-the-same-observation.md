# A holding shows provider cost and a return from the same observation

Status: accepted

Accepted amendment: [Yuanta Trade cost](#accepted-amendment-yuanta-trade-cost) below gives Yuanta Trade holdings in foreign securities and wealth products a cost. It replaces the statements below that Yuanta Trade has no cost until a live page confirms its cost columns.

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

## Accepted amendment: Yuanta Trade cost

A Yuanta Trade sync recorded the column titles and field ids of every holding grid on a live page ([how to print them](../agents/yuanta-trade-grid-columns.md)). They show which grids report a cost and which column holds its currency.

**Foreign securities carry 買入成本.** In the Oversea and InternationalSecurities stock, bond and structured product grids, a holding's cost is its 買入成本, in the row's 交易幣別, beside 原幣現值 as its value.

**Wealth products carry 投資成本.** In the Wealth fund and structured product grids, a holding's cost is its 投資成本, in the row's 計價幣別, beside 參考現值 (原幣) as its value.

**Each row passes every check or carries no cost.** A title does not say which currency a figure is in, so the App checks each holding row when it is captured. A cost grid names four columns: the cost, the currency and the value above, and the original-currency unrealized gain, 未實現損益 (原幣) or, in the Wealth grids, 未實現損益. A holding carries its cost only when all of these hold, checked in this order. The name in brackets is the reason the App records for a row that fails it.

1. The row is in one of the grids above, named by report and grid id. A grid elsewhere has no cost, even one that shows the same four titles.
2. The holding keeps a currency (`no-currency`). It keeps the first non-empty one of 交易幣別, 商品幣別, 計價幣別 and 幣別.
3. The grid's currency cell equals the currency the holding keeps (`currency-mismatch`).
4. The grid's value cell equals the original-currency value the holding keeps (`value-mismatch`). The holding keeps the first non-empty one of 原幣現值, 參考現值 (原幣) and 資產淨值. A row with none of them is valued in TWD and fails this check or the next.
5. The cost, the value and the gain are plain decimals (`not-decimal`).
6. The cost and the value are not negative (`negative`).
7. The value minus the cost equals the gain within 1.5 units of the coarsest decimal place the three figures show (`identity`). The page rounds each figure to its own last shown place, so each can be off by half a unit of that place, and three of them by 1.5 units of the coarsest. When all three show two decimals, their difference is a whole number of hundredths, so 0.01 passes and 0.02 does not. When the cost shows whole units beside a value and gain in hundredths, up to 1.50 passes. The App compares exact decimals, never floating-point numbers.

A row that fails any check has no cost and shows 「—」. The capture does not fail. A cost in TWD beside a value in USD misses the identity, and so does a gain that nets fees the cost leaves out.

**Domestic stocks show 「—」.** The domestic Stock grid reports 市值 and 損益 but no cost. 市值 − 損益 would be a cost the App infers, which this decision rules out, and a Taiwanese broker's 損益 often nets estimated fees and tax. Lending, futures, derivatives, cash and every other grid also show 「—」.

**Only a cost grid's cost and gain columns are completed.** The parser reads a column only when the page writes it as `field: '…', title: '…'`, in that order and with single quotes. That missed 買入成本 in the Oversea bond and structured product grids. For the grids above only, the App then takes a cost or gain column the parser missed from the grid's declared columns and appends it after the columns the parser read. It never changes, reorders or removes a column the parser read, and it adds no other column. It does not complete the value or the currency, because they feed a holding's valuation and record key, and the recorded columns show the parser already reads them in every cost grid. Every other grid, trade grids included, reads exactly as before. A trade grid's fee, price or memo written in another shape would otherwise start reading, change the trade's occurrence fingerprint and so its occurrence key, and fail every later sync that covers it with "A complete occurrence group cannot lose members".

**Each sync records how the check went.** The `source-structure-recorded` event gives each cost grid `costRows`: how many holding rows the check considered, how many carried a cost, and how many each check refused, under the reason names above. A grid that reports no cost has `costRows: null`. The event holds counts only, never a value, and the host and the store refuse counts that do not add up. `npm run yuanta-trade:grid-columns` prints them, so a live sync shows whether the check passes real rows.

**Recapture works as it does for Yuanta Fund.** `yuanta-trade/investment/canonical-v1` stays the installed contract. The route declares `cost` as a revisable payload field, for the reason given above for Yuanta Fund. A Yuanta Trade holding's record key comes from its account, product, as-of date, units and value, so cost never feeds it, and a check asserts this. A Yuanta Trade holding has no source lots, so `cost` is the only field it declares.

Consequences of the amendment:

- Only Yuanta Trade captures made after this amendment carry cost. The first sync after upgrade stores one new source record for each costed holding whose record key repeats, because its payload gains `cost`. Later unchanged syncs store none.
- A Wealth row reaches the ledger only when it has a 交易帳號 and a product code such as 商品代號. The recorded Wealth grid titles include neither, so Wealth holdings may not reach the ledger yet. Their cost applies once they do.
