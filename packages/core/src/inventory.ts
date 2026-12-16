import { assertIdentifier, assertNonnegativeInteger, checkedAdd } from './validation.ts'

export interface StockMovement {
  id: string
  /** Positive for receipt or return, negative for issue. */
  delta: number
}

/**
 * Recompute one item's quantity from its opening stock and complete ordered history.
 * Repeated identical event IDs are ignored within that history. A persistent store
 * must retain those IDs across synchronization attempts.
 */
export function applyStockMovements(
  initialQuantity: number,
  movements: readonly StockMovement[],
): number {
  assertNonnegativeInteger(initialQuantity, 'Opening stock')
  const seen = new Map<string, number>()
  let quantity = initialQuantity

  for (const movement of movements) {
    assertIdentifier(movement.id, 'Stock movement id')
    if (!Number.isSafeInteger(movement.delta)) {
      throw new RangeError('Stock movement delta must be a safe integer')
    }
    if (seen.has(movement.id)) {
      if (seen.get(movement.id) !== movement.delta) {
        throw new RangeError(`Conflicting stock movement id ${movement.id}`)
      }
      continue
    }

    const nextQuantity = checkedAdd(quantity, movement.delta, 'Stock quantity')
    if (nextQuantity < 0) {
      throw new RangeError('Stock movement would make quantity negative')
    }
    seen.set(movement.id, movement.delta)
    quantity = nextQuantity
  }

  return quantity
}
