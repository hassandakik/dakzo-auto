export function assertIdentifier(value: string, field: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${field} must be a nonempty string`)
  }
}

export function assertNonnegativeInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a nonnegative safe integer`)
  }
}

export function checkedAdd(left: number, right: number, field: string): number {
  const value = left + right
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${field} exceeds the safe integer range`)
  }
  return value
}
