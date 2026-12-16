import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyStockMovements, calculateInvoiceTotals } from '../src/index.ts'

describe('stock movements', () => {
  it('records a receipt, a job issue and a linked return', () => {
    assert.equal(applyStockMovements(5, [
      { id: 'delivery-1', delta: 10 },
      { id: 'job-1-issue', delta: -2 },
      { id: 'job-1-return', delta: 1 },
    ]), 14)
  })

  it('does not issue stock twice when the same movement is synchronized again', () => {
    assert.equal(applyStockMovements(5, [
      { id: 'job-1-issue', delta: -2 },
      { id: 'job-1-issue', delta: -2 },
    ]), 3)
  })

  it('rejects conflicting content for one movement id', () => {
    assert.throws(() => applyStockMovements(5, [
      { id: 'job-1-issue', delta: -2 },
      { id: 'job-1-issue', delta: -3 },
    ]), /Conflicting stock movement/)
  })

  it('rejects an underflow at the point it occurs', () => {
    assert.throws(() => applyStockMovements(1, [
      { id: 'job-1-issue', delta: -2 },
      { id: 'later-delivery', delta: 5 },
    ]), /negative/)
  })

  it('rejects unsafe opening quantities, fractional movements and overflow', () => {
    for (const quantity of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => applyStockMovements(quantity, []), /safe integer/)
    }
    for (const delta of [0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => applyStockMovements(1, [{ id: 'invalid', delta }]), /safe integer/)
    }
    assert.throws(() => applyStockMovements(Number.MAX_SAFE_INTEGER, [
      { id: 'overflow', delta: 1 },
    ]), /safe integer range/)
  })

  it('keeps invoice calculation independent from inventory mutation', () => {
    const movements = Object.freeze([Object.freeze({ id: 'job-1-issue', delta: -2 })])
    const quantityBeforeInvoice = applyStockMovements(5, movements)
    const invoice = calculateInvoiceTotals([
      { id: 'job-1-part', description: 'Example part', quantity: 2, unitPriceCents: 1500 },
    ])
    assert.equal(invoice.totalCents, 3000)
    assert.equal(applyStockMovements(5, movements), quantityBeforeInvoice)
    assert.deepEqual(movements, [{ id: 'job-1-issue', delta: -2 }])
  })
})
