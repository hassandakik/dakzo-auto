import { assertNonnegativeInteger } from './validation.ts'

export type Locale = 'en' | 'ar' | 'fr'
export type TextDirection = 'ltr' | 'rtl'

const numberLocales: Record<Locale, string> = {
  en: 'en-US',
  ar: 'ar-LB',
  fr: 'fr-FR',
}

function assertLocale(locale: Locale): void {
  if (locale !== 'en' && locale !== 'ar' && locale !== 'fr') {
    throw new RangeError('Unsupported locale')
  }
}

export function localeDirection(locale: Locale): TextDirection {
  assertLocale(locale)
  return locale === 'ar' ? 'rtl' : 'ltr'
}

/** Presentation only. Invoice arithmetic always uses integer cents. */
export function formatUsd(cents: number, locale: Locale = 'en'): string {
  assertNonnegativeInteger(cents, 'cents')
  assertLocale(locale)
  const formatter = new Intl.NumberFormat(numberLocales[locale], {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  const exactCents = BigInt(cents)
  const fraction = new Intl.NumberFormat(numberLocales[locale], {
    minimumIntegerDigits: 2,
    useGrouping: false,
  }).format(Number(exactCents % 100n))
  return formatter.formatToParts(Number(exactCents / 100n))
    .map(part => part.type === 'fraction' ? fraction : part.value)
    .join('')
}
