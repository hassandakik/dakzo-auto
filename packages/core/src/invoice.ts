import { assertIdentifier, assertNonnegativeInteger, checkedAdd } from './validation.ts'

export interface InvoiceLine {
  id: string
  description: string
  quantity: number
  unitPriceCents: number
}

export interface Payment {
  id: string
  amountCents: number
}

export interface InvoiceTotals {
  subtotalCents: number
  totalCents: number
  paidCents: number
  balanceCents: number
}

/** Recompute from the complete line and payment history. Inputs are never mutated. */
export function calculateInvoiceTotals(
  lines: readonly InvoiceLine[],
  payments: readonly Payment[] = [],
): InvoiceTotals {
  const lineIds = new Set<string>()
  let subtotalCents = 0

  for (const line of lines) {
    assertIdentifier(line.id, 'Invoice line id')
    if (lineIds.has(line.id)) {
      throw new RangeError(`Duplicate invoice line id ${line.id}`)
    }
    lineIds.add(line.id)
    if (typeof line.description !== 'string') {
      throw new TypeError('Invoice line description must be a string')
    }
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new RangeError('Invoice quantity must be a positive safe integer')
    }
    assertNonnegativeInteger(line.unitPriceCents, 'Unit price cents')
    const lineTotal = line.quantity * line.unitPriceCents
    if (!Number.isSafeInteger(lineTotal)) {
      throw new RangeError('Invoice line total exceeds the safe integer range')
    }
    subtotalCents = checkedAdd(subtotalCents, lineTotal, 'Invoice subtotal')
  }

  const paymentAmounts = new Map<string, number>()
  let paidCents = 0
  for (const payment of payments) {
    assertIdentifier(payment.id, 'Payment id')
    assertNonnegativeInteger(payment.amountCents, 'Payment cents')
    if (paymentAmounts.has(payment.id)) {
      if (paymentAmounts.get(payment.id) !== payment.amountCents) {
        throw new RangeError(`Conflicting payment id ${payment.id}`)
      }
      continue
    }
    paymentAmounts.set(payment.id, payment.amountCents)
    paidCents = checkedAdd(paidCents, payment.amountCents, 'Payment total')
  }

  if (paidCents > subtotalCents) {
    throw new RangeError('Payments exceed the invoice total')
  }

  return {
    subtotalCents,
    totalCents: subtotalCents,
    paidCents,
    balanceCents: subtotalCents - paidCents,
  }
}
