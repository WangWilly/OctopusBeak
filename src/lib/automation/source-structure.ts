import { maskNumbers } from "./number-mask.ts";

export const SOURCE_STRUCTURE_SOURCES = ["yuanta-trade"] as const;
export type SourceStructureSource = typeof SOURCE_STRUCTURE_SOURCES[number];

/** A column the parser matched: its field id and the title it matches against. */
export type SourceStructureColumn = Readonly<{ field: string; title: string }>;

/** A column object of the grid's column block, whatever its property order or quoting; `group` is its group headers' path. */
export type SourceStructureDeclaredColumn = Readonly<{
  field: string | null;
  title: string | null;
  group: string | null;
}>;

export const SOURCE_STRUCTURE_COST_REFUSALS = [
  "no-currency",
  "currency-mismatch",
  "value-mismatch",
  "not-decimal",
  "negative",
  "identity",
] as const;
export type SourceStructureCostRefusal = typeof SOURCE_STRUCTURE_COST_REFUSALS[number];

/** How many of a cost grid's holding rows carried a cost, and why the others did not (ADR 0175). */
export type SourceStructureCostRows = Readonly<{
  considered: number;
  carried: number;
  refused: Readonly<Record<SourceStructureCostRefusal, number>>;
}>;

/** A trade row's direction as its action gives it; `unsupported` for an action the mapper does not admit. */
const SOURCE_STRUCTURE_DIRECTIONS = ["outflow", "inflow", "unsupported"] as const;
export type SourceStructureDirection = typeof SOURCE_STRUCTURE_DIRECTIONS[number];

/** A trade grid's rows of one direction, and how many of them hold a negative quantity or cash amount. */
export type SourceStructureSignCounts = Readonly<{ rows: number; negativeQuantity: number; negativeCash: number }>;

/** How a trade grid's dated rows sign their quantity and cash, by direction (issue #616). */
export type SourceStructureSignRows = Readonly<{
  considered: number;
  byDirection: Readonly<Record<SourceStructureDirection, SourceStructureSignCounts>>;
}>;

type SourceStructureGridColumns = Readonly<{
  reportType: string;
  gridId: string;
  columns: readonly SourceStructureColumn[];
  declaredColumns: readonly SourceStructureDeclaredColumn[];
  /** How many `field:` properties the grid's column block spells out. */
  fieldDeclarations: number;
}>;

/** A holding grid's `costRows` is null when the grid reports no cost. */
export type SourceStructureHoldingGrid = SourceStructureGridColumns & Readonly<{ costRows: SourceStructureCostRows | null; signRows?: never }>;
export type SourceStructureTradeGrid = SourceStructureGridColumns & Readonly<{ signRows: SourceStructureSignRows; costRows?: never }>;

/** One source grid as its column definitions and row counts, without a single cell of it. */
export type SourceStructureGrid = SourceStructureHoldingGrid | SourceStructureTradeGrid;

/** The column definitions a run read, kept so a live page's columns can be confirmed before they are mapped. */
export type SourceStructure = Readonly<{
  source: SourceStructureSource;
  grids: readonly SourceStructureGrid[];
}>;

const MAX_GRIDS = 32;
const MAX_COLUMNS = 64;
const MAX_TEXT = 48;
// Far below the worker frame limit, so the event can never fail the frame check.
const MAX_BYTES = 256 * 1024;
const SOURCES: ReadonlySet<string> = new Set(SOURCE_STRUCTURE_SOURCES);
const MASK = "[已遮蔽]";

/**
 * A title never carries an account number or an amount. ADR 0081's rule masks six or more
 * digits however they are split; comma-grouped amounts and any run of four digits are masked too.
 */
function structureText(value: string): string {
  const masked = maskNumbers(value)
    .replace(/\p{Nd}{1,3}(?:[,，]\p{Nd}{3})+/gu, MASK)
    .replace(/\p{Nd}{4,}/gu, MASK);
  return Array.from(masked).slice(0, MAX_TEXT).join("");
}

const optionalText = (value: string | null) => value === null ? null : structureText(value);
const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

export function sourceStructure(source: SourceStructureSource, grids: readonly SourceStructureGrid[]): SourceStructure {
  const recorded = grids.slice(0, MAX_GRIDS).map((grid) => ({
    reportType: structureText(grid.reportType),
    gridId: structureText(grid.gridId),
    columns: grid.columns.slice(0, MAX_COLUMNS).map((column) => ({
      field: structureText(column.field),
      title: structureText(column.title),
    })),
    declaredColumns: grid.declaredColumns.slice(0, MAX_COLUMNS).map((column) => ({
      field: optionalText(column.field),
      title: optionalText(column.title),
      group: optionalText(column.group),
    })),
    fieldDeclarations: grid.fieldDeclarations,
    ...(grid.signRows === undefined ? { costRows: grid.costRows } : { signRows: grid.signRows }),
  }));
  while (recorded.length > 0 && byteLength({ source, grids: recorded }) > MAX_BYTES) recorded.pop();
  return { source, grids: recorded };
}

const isText = (value: unknown): value is string => typeof value === "string" && structureText(value) === value;
const isOptionalText = (value: unknown) => value === null || isText(value);

function isRecordWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Counts that add up: every considered row either carried a cost or was refused for one reason. */
function isCostRows(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecordWithKeys(value, ["considered", "carried", "refused"])) return false;
  const { considered, carried, refused } = value;
  if (!isCount(considered) || !isCount(carried) || !isRecordWithKeys(refused, SOURCE_STRUCTURE_COST_REFUSALS)) return false;
  const counts = SOURCE_STRUCTURE_COST_REFUSALS.map((reason) => refused[reason]);
  return counts.every(isCount) && carried + counts.reduce((total, count) => total + count, 0) === considered;
}

function isSignCounts(value: unknown): value is SourceStructureSignCounts {
  if (!isRecordWithKeys(value, ["rows", "negativeQuantity", "negativeCash"])) return false;
  const { rows, negativeQuantity, negativeCash } = value;
  return isCount(rows) && isCount(negativeQuantity) && isCount(negativeCash)
    && negativeQuantity <= rows && negativeCash <= rows;
}

/** Counts that add up: every considered row has one direction, and no direction has more negative cells than rows. */
function isSignRows(value: unknown): boolean {
  if (!isRecordWithKeys(value, ["considered", "byDirection"])) return false;
  const { considered, byDirection } = value;
  if (!isCount(considered) || !isRecordWithKeys(byDirection, SOURCE_STRUCTURE_DIRECTIONS)) return false;
  const counts = SOURCE_STRUCTURE_DIRECTIONS.map((direction) => byDirection[direction]);
  return counts.every(isSignCounts) && counts.reduce((total, count) => total + count.rows, 0) === considered;
}

function hasGridColumns({ reportType, gridId, columns, declaredColumns, fieldDeclarations }: Record<string, unknown>): boolean {
  return isText(reportType)
    && isText(gridId)
    && Array.isArray(columns)
    && columns.length <= MAX_COLUMNS
    && columns.every((column) => isRecordWithKeys(column, ["field", "title"]) && isText(column.field) && isText(column.title))
    && Array.isArray(declaredColumns)
    && declaredColumns.length <= MAX_COLUMNS
    && declaredColumns.every((column) => isRecordWithKeys(column, ["field", "title", "group"])
      && isOptionalText(column.field) && isOptionalText(column.title) && isOptionalText(column.group))
    && isCount(fieldDeclarations);
}

const GRID_COLUMN_KEYS = ["reportType", "gridId", "columns", "declaredColumns", "fieldDeclarations"] as const;

function isGrid(value: unknown): boolean {
  if (isRecordWithKeys(value, [...GRID_COLUMN_KEYS, "costRows"])) return hasGridColumns(value) && isCostRows(value.costRows);
  if (isRecordWithKeys(value, [...GRID_COLUMN_KEYS, "signRows"])) return hasGridColumns(value) && isSignRows(value.signRows);
  return false;
}

/** Boundary check: only what `sourceStructure` can produce is admitted. */
export function isSourceStructure(value: unknown): value is SourceStructure {
  if (!isRecordWithKeys(value, ["source", "grids"])) return false;
  const { source, grids } = value;
  return typeof source === "string"
    && SOURCES.has(source)
    && Array.isArray(grids)
    && grids.length <= MAX_GRIDS
    && grids.every(isGrid)
    && byteLength(value) <= MAX_BYTES;
}
