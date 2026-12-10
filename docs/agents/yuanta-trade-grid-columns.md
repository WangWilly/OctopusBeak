# Reading Yuanta Trade's holding grid columns

Yuanta Trade's holding parser reads each column by its title. [ADR 0175](../adr/0175-a-holding-shows-provider-cost-and-a-return-from-the-same-observation.md) maps a holding's cost from the titles a live sync recorded. Each Yuanta Trade sync records the columns of every holding grid it reads, both those the parser matched and every column the grid declares, so a renamed or missed column shows. For each grid that reports a cost, it also records how many rows carried one and why the others did not. This guide shows how to print them.

## What a sync records

When the last requested holding report has been read, the workflow emits one `source-structure-recorded` run event with stage `collection` and outcome `advanced`. Its `sourceStructure` field holds the source and one entry for each holding grid:

```json
{
  "source": "yuanta-trade",
  "grids": [
    {
      "reportType": "Oversea",
      "gridId": "gridBond",
      "columns": [
        { "field": "Code", "title": "商品代號" },
        { "field": "Value", "title": "原幣現值" },
        { "field": "Currency", "title": "交易幣別" },
        { "field": "Gain", "title": "未實現損益 (原幣)" },
        { "field": "Cost", "title": "買入成本" }
      ],
      "declaredColumns": [
        { "field": "Code", "title": "商品代號", "group": null },
        { "field": "Cost", "title": "買入成本", "group": null },
        { "field": "Value", "title": "原幣現值", "group": null },
        { "field": "Currency", "title": "交易幣別", "group": null },
        { "field": "Gain", "title": "未實現損益 (原幣)", "group": null }
      ],
      "fieldDeclarations": 5,
      "costRows": {
        "considered": 4,
        "carried": 3,
        "refused": {
          "no-currency": 0,
          "currency-mismatch": 0,
          "value-mismatch": 0,
          "not-decimal": 0,
          "negative": 0,
          "identity": 1
        }
      }
    }
  ]
}
```

- `columns` lists the field id and title of each column the parser matched, in page order. The parser reads only `field: '…', title: '…'` written in that order with single quotes. In a grid that reports a cost, it then appends the cost or gain column it missed, taken from `declaredColumns`. In this example the page wrote 買入成本 another way, so it comes last.
- `declaredColumns` lists every column object in the grid's `columns: [...]` block, whatever its property order or quoting. A group header has no field, and each column under it names the group titles in `group`.
- `fieldDeclarations` counts the `field:` properties in that block.
- `costRows` is `null` for a grid that reports no cost. For a cost grid, it counts the holding rows the cost check considered, the rows that carried a cost, and the rows each check refused. ADR 0175 lists the checks and their reason names. The counts always add up to `considered`.

When `columns` is shorter than the declared columns that have a field, the parser misses a column. So a missing cost column can be told apart from a cost column the parser cannot read.

The event never holds a cell value, an account number, or an amount. A cost grid's `costRows` holds counts of rows and nothing else. Titles and field ids are masked by the [ADR 0081](../adr/0081-error-reports-sent-by-hand.md) rule for Error report notes. Full-width digits and separators are folded first, and six or more digits, however split by spaces, dashes, dots or slashes, become `[已遮蔽]`. Comma-grouped numbers such as `1,234,567` and any run of four digits are masked the same way. Each text is capped at 48 characters, and the whole record at 256 KiB by leaving out its last grids. The host and the store refuse a `sourceStructure` that breaks these rules, including row counts that do not add up. The event is stored with the run's other events in `automation_task_runs.record_json` and is kept for 30 days, like every run event. The App does not show it.

## Print the latest columns

1. Run a Yuanta Trade sync in an App built from a version that records the columns.
2. Quit Octopus Beak. The script reads a copy of the store, and the copy is consistent only while nothing writes to the store. The script refuses a store that a running App holds.
3. Run the script:

   ```sh
   npm run yuanta-trade:grid-columns
   npm run yuanta-trade:grid-columns -- <dataDir>
   ```

   Without `dataDir`, the script reads `data/pglite` under `OCTOPUSBEAK_USER_DATA`, or under `~/Library/Application Support/OctopusBeak`. Pass `dataDir` to read another PGlite folder, such as a copy of the store.

The script copies the folder to a temporary folder, reads the copy, and removes it. It prints the newest recorded event, one grid at a time, with each column's field id in brackets. For a cost grid it ends with the row counts and names only the reasons that refused a row:

```text
Yuanta Trade run of yuanta-trade, started 2026-12-08T00:00:00.000Z, recorded 2026-12-08T00:00:00.000Z.
Oversea (gridBond): the parser matched 5 columns; the column block declares 5 column objects and 5 fields.
  Parser columns:
    1. 商品代號 [Code]
    2. 原幣現值 [Value]
    3. 交易幣別 [Currency]
    4. 未實現損益 (原幣) [Gain]
    5. 買入成本 [Cost]
  Declared columns:
    1. 商品代號 [Code]
    2. 買入成本 [Cost]
    3. 原幣現值 [Value]
    4. 交易幣別 [Currency]
    5. 未實現損益 (原幣) [Gain]
  Cost rows: 4 considered, 3 carried a cost; refused: identity 1.
```

It exits with 2 when no Yuanta Trade run has recorded its columns, and with 1 when the folder is not a PGlite store or is held by a running App.
