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

/** One source grid as its column definitions, without a single cell of it. */
export type SourceStructureGrid = Readonly<{
  reportType: string;
  gridId: string;
  columns: readonly SourceStructureColumn[];
  declaredColumns: readonly SourceStructureDeclaredColumn[];
  /** How many `field:` properties the grid's column block spells out. */
  fieldDeclarations: number;
}>;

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

function isGrid(value: unknown): boolean {
  if (!isRecordWithKeys(value, ["reportType", "gridId", "columns", "declaredColumns", "fieldDeclarations"])) return false;
  const { reportType, gridId, columns, declaredColumns, fieldDeclarations } = value;
  return isText(reportType)
    && isText(gridId)
    && Array.isArray(columns)
    && columns.length <= MAX_COLUMNS
    && columns.every((column) => isRecordWithKeys(column, ["field", "title"]) && isText(column.field) && isText(column.title))
    && Array.isArray(declaredColumns)
    && declaredColumns.length <= MAX_COLUMNS
    && declaredColumns.every((column) => isRecordWithKeys(column, ["field", "title", "group"])
      && isOptionalText(column.field) && isOptionalText(column.title) && isOptionalText(column.group))
    && Number.isSafeInteger(fieldDeclarations)
    && (fieldDeclarations as number) >= 0;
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
