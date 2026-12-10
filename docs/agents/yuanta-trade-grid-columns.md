# Reading Yuanta Trade's holding grid columns

Yuanta Trade's holding parser reads cost and return columns by title, but no live page has confirmed those titles or their currency. [ADR 0175](../adr/0175-a-holding-shows-provider-cost-and-a-return-from-the-same-observation.md) keeps Yuanta Trade without cost until one does. Each Yuanta Trade sync now records the columns of every holding grid it reads, both those the parser matched and every column the grid declares. This guide shows how to print them.

## What a sync records

When the last requested holding report has been read, the workflow emits one `source-structure-recorded` run event with stage `collection` and outcome `advanced`. Its `sourceStructure` field holds the source and one entry for each holding grid:

```json
{
  "source": "yuanta-trade",
  "grids": [
    {
      "reportType": "Oversea",
      "gridId": "gridOversea",
      "columns": [
        { "field": "Code", "title": "商品代號" },
        { "field": "CostAmt", "title": "投資成本" },
        { "field": "PnlOrig", "title": "原幣" }
      ],
      "declaredColumns": [
        { "field": "Code", "title": "商品代號", "group": null },
        { "field": "CostAmt", "title": "投資成本", "group": null },
        { "field": null, "title": "未實現損益", "group": null },
        { "field": "PnlOrig", "title": "原幣", "group": "未實現損益" }
      ],
      "fieldDeclarations": 3
    }
  ]
}
```

- `columns` lists the field id and title of each column the parser matched, in page order. The parser reads every object in the grid's options that has both a `field` and a `title`, whatever its property order, quoting or other properties. That includes objects outside the column block, such as a detail grid's columns.
- `declaredColumns` lists every column object in the grid's `columns: [...]` block, whatever its property order or quoting. A group header has no field, and each column under it names the group titles in `group`.
- `fieldDeclarations` counts the `field:` properties in that block.

When `columns` is shorter than the declared columns that have a field, the parser misses a column. So a missing cost column can be told apart from a cost column the parser cannot read.

The event never holds a cell value, a row count, an account number, or an amount. Titles and field ids are masked by the [ADR 0081](../adr/0081-error-reports-sent-by-hand.md) rule for Error report notes. Full-width digits and separators are folded first, and six or more digits, however split by spaces, dashes, dots or slashes, become `[已遮蔽]`. Comma-grouped numbers such as `1,234,567` and any run of four digits are masked the same way. Each text is capped at 48 characters, and the whole record at 256 KiB by leaving out its last grids. The host and the store refuse a `sourceStructure` that breaks these rules. The event is stored with the run's other events in `automation_task_runs.record_json` and is kept for 30 days, like every run event. The App does not show it.

## Print the latest columns

1. Run a Yuanta Trade sync in an App built from a version that records the columns.
2. Quit Octopus Beak. The script reads a copy of the store, and the copy is consistent only while nothing writes to the store. The script refuses a store that a running App holds.
3. Run the script:

   ```sh
   npm run yuanta-trade:grid-columns
   npm run yuanta-trade:grid-columns -- <dataDir>
   ```

   Without `dataDir`, the script reads `data/pglite` under `OCTOPUSBEAK_USER_DATA`, or under `~/Library/Application Support/OctopusBeak`. Pass `dataDir` to read another PGlite folder, such as a copy of the store.

The script copies the folder to a temporary folder, reads the copy, and removes it. It prints the newest recorded event, one grid at a time, with each column's field id in brackets:

```text
Yuanta Trade run of yuanta-trade, started 2026-12-08T00:00:00.000Z, recorded 2026-12-08T00:00:00.000Z.
Oversea (gridOversea): the parser matched 3 columns; the column block declares 4 column objects and 3 fields.
  Parser columns:
    1. 商品代號 [Code]
    2. 投資成本 [CostAmt]
    3. 原幣 [PnlOrig]
  Declared columns:
    1. 商品代號 [Code]
    2. 投資成本 [CostAmt]
    3. 未實現損益 [no field]
    4. 未實現損益 / 原幣 [PnlOrig]
```

It exits with 2 when no Yuanta Trade run has recorded its columns, and with 1 when the folder is not a PGlite store or is held by a running App.
