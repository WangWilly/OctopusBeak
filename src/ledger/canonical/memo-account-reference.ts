/**
 * A complete account number that a deposit row's note names, read by the
 * grammar of the source that wrote the description (ADR 0171). Each source
 * declares its own contract; a source without one names no account.
 */
export type MemoAccountReference = Readonly<{
  /** The account digits after the contract's declared normalization. */
  accountDigits: string;
  contractVersion: MemoAccountReferenceContractVersion;
}>;

type MemoAccountReferenceContract = Readonly<{
  version: string;
  /** Matches the note, the text after the label's ` · `; group 1 is the account. */
  note: RegExp;
}>;

/**
 * Keyed by the writer's `integrationNamespace/stream`, not the account's
 * Institution: TDCC also writes `摘要 · 附註` for accounts Fubon and SinoPac
 * maintain, and its memo follows no bank's grammar.
 */
const CONTRACTS = {
  // A 14-digit account, or the same account left-padded with 00 to sixteen
  // digits, then the end of the note or a Han branch name.
  "fubon/domestic-deposit": {
    version: "fubon/domestic-deposit-note-account/v1",
    note: /^(?:00)?([0-9]{14})(?:\s*[\p{Script=Han}]{2,12})?$/u,
  },
  // Exactly 14 digits, then the end of the note or a symbol that is neither a
  // digit nor a mask character.
  "sinopac/domestic-deposit": {
    version: "sinopac/domestic-deposit-note-account/v1",
    note: /^([0-9]{14})(?![0-9*＊xX•])/u,
  },
} as const satisfies Record<string, MemoAccountReferenceContract>;

export type MemoAccountReferenceContractVersion = (typeof CONTRACTS)[keyof typeof CONTRACTS]["version"];

/** The `integrationNamespace/stream` writers whose notes can name an account. */
export const MEMO_ACCOUNT_REFERENCE_SCOPES: readonly string[] = Object.keys(CONTRACTS);

const LABEL_SEPARATOR = " · ";

export function memoAccountReference(
  source: Readonly<{ integrationNamespace: string; stream: string }>,
  description: string | null,
): MemoAccountReference | null {
  const contract: MemoAccountReferenceContract | undefined =
    CONTRACTS[`${source.integrationNamespace}/${source.stream}` as keyof typeof CONTRACTS];
  if (!contract || description === null) return null;
  const separator = description.indexOf(LABEL_SEPARATOR);
  if (separator < 0) return null;
  const match = contract.note.exec(description.slice(separator + LABEL_SEPARATOR.length).trim());
  return match ? { accountDigits: match[1]!, contractVersion: contract.version as MemoAccountReferenceContractVersion } : null;
}

/**
 * The digits two complete account numbers are compared by, or null for a
 * masked or non-numeric value. Owned account numbers are stored as the source
 * showed them, some with their own leading zeros, so both sides drop theirs.
 */
export function accountNumberComparisonKey(value: string): string | null {
  const digits = value.replace(/[\s-]+/gu, "");
  if (!/^[0-9]+$/u.test(digits)) return null;
  return digits.replace(/^0+/u, "") || null;
}
