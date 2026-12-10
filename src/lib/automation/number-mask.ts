/**
 * Six or more digits, however they are split by spaces, dashes, dots or slashes, look like an
 * account or card number (ADR 0081). Full-width digits, dashes, dots and slashes are folded first.
 */
const LONG_NUMBER = /\d(?:[\s.\/\-\u2010-\u2015]*\d){5,}/gu;

export function maskNumbers(text: string): string {
  // Only digits and dashes are folded, so the rest of the text keeps its punctuation.
  const folded = text
    .replace(/[\uff10-\uff19]/gu, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[\uff0d\uff0e\uff0f]/gu, (mark) => String.fromCharCode(mark.charCodeAt(0) - 0xfee0));
  return folded.replace(LONG_NUMBER, "[已遮蔽]");
}
