import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { calculateInvoiceTotals, formatUsd, localeDirection } from '../src/index.ts'
import type { InvoiceLine, Locale, Payment } from '../src/index.ts'

const line = (overrides: Partial<InvoiceLine> = {}): InvoiceLine => ({
  id: 'service-1',
  description: 'Example labour',
  quantity: 1,
  unitPriceCents: 2500,
  ...overrides,
})

describe('invoice totals', () => {
  it('keeps cent arithmetic exact and accounts for partial payments', () => {
    const result = calculateInvoiceTotals([
      line({ id: 'small-part', quantity: 3, unitPriceCents: 10 }),
      line({ id: 'service', unitPriceCents: 20 }),
    ], [{ id: 'receipt-1', amountCents: 17 }])
    assert.deepEqual(result, {
      subtotalCents: 50,
      totalCents: 50,
      paidCents: 17,
      balanceCents: 33,
    })
  })

  it('deduplicates a retried payment without counting it twice', () => {
    const result = calculateInvoiceTotals([line()], [
      { id: 'receipt-1', amountCents: 1000 },
      { id: 'receipt-1', amountCents: 1000 },
      { id: 'receipt-2', amountCents: 1500 },
    ])
    assert.equal(result.paidCents, 2500)
    assert.equal(result.balanceCents, 0)
  })

  it('rejects conflicting versions of the same payment', () => {
    assert.throws(() => calculateInvoiceTotals([line()], [
      { id: 'receipt-1', amountCents: 1000 },
      { id: 'receipt-1', amountCents: 1200 },
    ]), /Conflicting payment/)
  })

  it('rejects an overpayment instead of producing a negative balance', () => {
    assert.throws(() => calculateInvoiceTotals([line()], [
      { id: 'receipt-1', amountCents: 2501 },
    ]), /Payments exceed/)
  })

  it('does not silently double an invoice line with a duplicate id', () => {
    assert.throws(() => calculateInvoiceTotals([line(), line()]), /Duplicate invoice line/)
  })

  it('rejects non-integer, negative and non-finite cents', () => {
    for (const value of [-1, 0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => calculateInvoiceTotals([line({ unitPriceCents: value })]), /safe integer/)
      assert.throws(() => calculateInvoiceTotals([line()], [
        { id: 'receipt-1', amountCents: value },
      ]), /safe integer/)
    }
  })

  it('rejects zero, fractional and non-finite quantities', () => {
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => calculateInvoiceTotals([line({ quantity: value })]), /positive safe integer/)
    }
  })

  it('detects multiplication and accumulation overflow', () => {
    assert.throws(() => calculateInvoiceTotals([
      line({ quantity: 2, unitPriceCents: Number.MAX_SAFE_INTEGER }),
    ]), /safe integer range/)
    assert.throws(() => calculateInvoiceTotals([
      line({ id: 'large', unitPriceCents: Number.MAX_SAFE_INTEGER }),
      line({ id: 'small', unitPriceCents: 1 }),
    ]), /safe integer range/)
    assert.throws(() => calculateInvoiceTotals([
      line({ unitPriceCents: Number.MAX_SAFE_INTEGER }),
    ], [
      { id: 'receipt-1', amountCents: Number.MAX_SAFE_INTEGER },
      { id: 'receipt-2', amountCents: 1 },
    ]), /safe integer range/)
  })

  it('preserves input records and accepts an empty draft', () => {
    const lines = Object.freeze([Object.freeze(line())])
    const payments: readonly Payment[] = Object.freeze([
      Object.freeze({ id: 'receipt-1', amountCents: 500 }),
    ])
    assert.equal(calculateInvoiceTotals(lines, payments).balanceCents, 2000)
    assert.deepEqual(lines, [line()])
    assert.deepEqual(payments, [{ id: 'receipt-1', amountCents: 500 }])
    assert.deepEqual(calculateInvoiceTotals([]), {
      subtotalCents: 0, totalCents: 0, paidCents: 0, balanceCents: 0,
    })
  })

  it('rejects missing identity used for idempotency', () => {
    assert.throws(() => calculateInvoiceTotals([line({ id: ' ' })]), /nonempty/)
    assert.throws(() => calculateInvoiceTotals([line()], [{ id: '', amountCents: 100 }]), /nonempty/)
  })
})

describe('locales and USD presentation', () => {
  it('uses right-to-left direction for Arabic and left-to-right for English and French', () => {
    assert.equal(localeDirection('ar'), 'rtl')
    assert.equal(localeDirection('en'), 'ltr')
    assert.equal(localeDirection('fr'), 'ltr')
  })

  it('formats cents without losing the final cent at the safe integer boundary', () => {
    assert.equal(formatUsd(1), '$0.01')
    assert.equal(formatUsd(123456), '$1,234.56')
    assert.equal(formatUsd(Number.MAX_SAFE_INTEGER), '$90,071,992,547,409.91')
  })

  it('uses locale-specific decimal presentation', () => {
    assert.match(formatUsd(123456, 'fr'), /234,56/)
    assert.notEqual(formatUsd(123456, 'fr'), formatUsd(123456, 'en'))
    assert.ok(formatUsd(123456, 'ar').length > 0)
  })

  it('rejects unsupported locales and invalid money', () => {
    assert.throws(() => localeDirection('es' as Locale), /Unsupported locale/)
    assert.throws(() => formatUsd(100, 'es' as Locale), /Unsupported locale/)
    assert.throws(() => formatUsd(1.5), /safe integer/)
  })
})
