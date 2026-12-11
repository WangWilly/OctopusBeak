import { exactToNumber, type ExactMoney } from "$lib/shared-money/exact-money.ts";
import type { Locale } from "$lib/i18n/i18n.ts";
import { formatAmount, formatMoney } from "$lib/shared-money/money.ts";

export type { ExactMoney };

export function moneyText(amount: ExactMoney, locale: Locale, signed = false) {
  return formatMoney({
    currency: amount.currency,
    value: exactToNumber(amount),
    exact: { coefficient: amount.coefficient, scale: amount.scale },
  }, { locale, signed });
}

/** Two amounts of one currency as a range that writes the currency once, e.g. `TWD 55–100`. */
export function moneyRangeText(lowest: ExactMoney, highest: ExactMoney, locale: Locale) {
  const high = formatAmount(exactToNumber(highest), highest.currency, { locale }, { coefficient: highest.coefficient, scale: highest.scale });
  return `${moneyText(lowest, locale)}–${high}`;
}
