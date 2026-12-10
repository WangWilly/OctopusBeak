# Reading Yuanta Trade's holding grid columns

Yuanta Trade's holding parser reads cost and return columns by title, but no live page has confirmed those titles or their currency. [ADR 0175](../adr/0175-a-holding-shows-provider-cost-and-a-return-from-the-same-observation.md) keeps Yuanta Trade without cost until one does. Each Yuanta Trade sync now records the column titles of every holding grid it reads. This guide shows how to print them.

## What a sync records

When the last requested holding report has been read, the workflow emits one `source-structure-recorded` run event with stage `collection` and outcome `advanced`. Its `sourceStructure` field holds the source and one entry for each holding grid:

```json
{
  "source": "yuanta-trade",
  "grids": [
    { "reportType": "Stock", "gridId": "gridStock", "columns": ["股票代號", "成本價格", "買入成本"] }
  ]
}
```

`columns` lists the titles in page order, exactly as the parser matches them. The event never holds a cell value, a row count, an account number, or an amount. Each run of four or more digits in a title becomes `####`, and each title is capped at 48 characters. The host and the store refuse a `sourceStructure` that breaks these rules. The event is stored with the run's other events in `automation_task_runs.record_json` and is kept for 30 days, like every run event. The App does not show it.

## Print the latest columns

1. Run a Yuanta Trade sync in an App built from a version that records the columns.
2. Quit Octopus Beak. The script reads a copy of the store, and the copy is consistent only while nothing writes to the store. The script refuses a store that a running App holds.
3. Run the script:

   ```sh
   npm run yuanta-trade:grid-columns
   npm run yuanta-trade:grid-columns -- <dataDir>
   ```

   Without `dataDir`, the script reads `data/pglite` under `OCTOPUSBEAK_USER_DATA`, or under `~/Library/Application Support/OctopusBeak`. Pass `dataDir` to read another PGlite folder, such as a copy of the store.

The script copies the folder to a temporary folder, reads the copy, and removes it. It prints the newest recorded event, one grid at a time:

```text
Yuanta Trade run of yuanta-trade, started 2026-12-08T00:00:00.000Z, recorded 2026-12-08T00:00:00.000Z.
Stock (gridStock), 3 columns:
  1. 股票代號
  2. 成本價格
  3. 買入成本
```

It exits with 2 when no Yuanta Trade run has recorded its columns, and with 1 when the folder is not a PGlite store or is held by a running App.
