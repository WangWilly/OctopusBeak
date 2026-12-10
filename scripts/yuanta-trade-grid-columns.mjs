/**
 * Prints the holding and trade grid columns the latest Yuanta Trade sync
 * recorded (its `source-structure-recorded` run events): those the parser
 * matched beside every column the grid declares, so a live page's cost
 * columns can be confirmed (ADR 0175). For each cost grid it also prints how
 * many rows carried a cost and why the others did not, and for each trade
 * grid how many rows of each direction hold a negative quantity or cash
 * amount (issue #616).
 *
 *   npm run yuanta-trade:grid-columns -- [dataDir]
 *
 * `dataDir` is the PGlite folder, `data/pglite` under the app's user data
 * folder; it defaults to the one `OCTOPUSBEAK_USER_DATA` or the installed app
 * uses. Quit the app first: the script reads a copy of the folder, which is
 * consistent only while nothing writes to it, and refuses a folder a running
 * store holds. The folder itself is only read, and the copy is removed.
 */
import { constants, cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const RUNNING = "postmaster.pid";
const CODE = "source-structure-recorded";

function defaultDataDir() {
  const userData = process.env.OCTOPUSBEAK_USER_DATA || join(homedir(), "Library", "Application Support", "OctopusBeak");
  return join(userData, "data", "pglite");
}

const heldMessage = (folder) =>
  `${folder} is held by a running store, or was not closed cleanly. Quit the app, or open and quit it once, then run again.`;

/** Every Yuanta Trade structure event of the newest run that recorded one, in the order the run recorded them. */
function latestStructures(rows) {
  for (const row of rows) {
    let events;
    try {
      events = JSON.parse(row.record_json).events;
    } catch {
      continue;
    }
    if (!Array.isArray(events)) continue;
    const recorded = events.filter((candidate) =>
      candidate?.code === CODE && candidate.sourceStructure?.source === "yuanta-trade");
    if (recorded.length > 0) return { taskId: row.task_id, startedAt: row.started_at, events: recorded };
  }
  return undefined;
}

const columnLine = ({ field, title, group }, index) =>
  `    ${index + 1}. ${group ? `${group} / ` : ""}${title ?? "(no title)"} [${field ?? "no field"}]`;

/** A cost grid's row counts; a grid without them, or recorded before they were, prints none. */
function costLines(costRows) {
  if (!costRows) return [];
  const refused = Object.entries(costRows.refused).filter(([, count]) => count > 0)
    .map(([reason, count]) => `${reason} ${count}`);
  return [`  Cost rows: ${costRows.considered} considered, ${costRows.carried} carried a cost; `
    + `refused: ${refused.length === 0 ? "none" : refused.join(", ")}.`];
}

/** A trade grid's sign counts by direction; a holding grid has none. */
function signLines(signRows) {
  if (!signRows) return [];
  const directions = Object.entries(signRows.byDirection).map(([direction, counts]) =>
    `${direction} ${counts.rows} (negative quantity ${counts.negativeQuantity}, negative cash ${counts.negativeCash})`);
  return [`  Sign rows: ${signRows.considered} considered; ${directions.join("; ")}.`];
}

function format({ taskId, startedAt, events }) {
  return events.flatMap((event) => [
    `Yuanta Trade run of ${taskId}, started ${startedAt}, recorded ${event.occurredAt}.`,
    ...event.sourceStructure.grids.flatMap((grid) => [
      `${grid.reportType} (${grid.gridId}): the parser matched ${grid.columns.length} columns; `
        + `the column block declares ${grid.declaredColumns.length} column objects and ${grid.fieldDeclarations} fields.`,
      "  Parser columns:",
      ...grid.columns.map((column, index) => columnLine({ ...column, group: null }, index)),
      "  Declared columns:",
      ...grid.declaredColumns.map(columnLine),
      ...costLines(grid.costRows),
      ...signLines(grid.signRows),
    ]),
  ]).join("\n");
}

async function main(dataDir) {
  const source = resolve(dataDir ?? defaultDataDir());
  if (!existsSync(join(source, "PG_VERSION"))) {
    console.error(`${source} is not a PGlite data folder.`);
    return 1;
  }
  if (existsSync(join(source, RUNNING))) {
    console.error(heldMessage(source));
    return 1;
  }
  const copy = mkdtempSync(join(tmpdir(), "octopus-beak-grid-columns-"));
  try {
    cpSync(source, copy, { recursive: true, mode: constants.COPYFILE_FICLONE });
    if (existsSync(join(source, RUNNING)) || existsSync(join(copy, RUNNING))) {
      console.error(heldMessage(source));
      return 1;
    }
    const database = await PGlite.create(copy);
    try {
      const { rows } = await database.query(
        "SELECT task_id, started_at, record_json FROM automation_task_runs WHERE record_json LIKE $1 ORDER BY started_at DESC, task_run_id DESC",
        [`%${CODE}%`],
      );
      const latest = latestStructures(rows);
      if (!latest) {
        console.error("No Yuanta Trade run has recorded its grid columns. Run a Yuanta Trade sync on this version, quit the app, then run again.");
        return 2;
      }
      console.log(format(latest));
      return 0;
    } finally {
      await database.close();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

process.exitCode = await main(process.argv[2]);
