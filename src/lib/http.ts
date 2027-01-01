/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export const PAYMENT_METHODS = ['UPI', 'Cash', 'Card', 'Bank', 'Other'] as const

const MAX_AMOUNT = 1_000_000_000

export const text = (value: unknown, field: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} is required`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw new HttpError(400, `${field} must be ${max} characters or fewer`)
  return trimmed
}

export const optionalText = (value: unknown, field: string, max: number): string | null =>
  value === null || value === undefined || value === '' ? null : text(value, field, max)

export const amount = (value: unknown, field = 'Amount'): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new HttpError(400, `${field} must be more than 0`)
  }
  if (value > MAX_AMOUNT) throw new HttpError(400, `${field} is too large`)
  return Math.round(value * 100) / 100
}

/** null clears the value */
export const optionalAmount = (value: unknown, field: string): number | null =>
  value === null ? null : amount(value, field)

export const date = (value: unknown): Date => {
  const parsed = typeof value === 'string' ? new Date(value) : new Date(NaN)
  const year = parsed.getUTCFullYear()
  if (Number.isNaN(parsed.getTime()) || year < 2000 || year > 2100) {
    throw new HttpError(400, 'Date is not valid')
  }
  return parsed
}

export const paymentMethod = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  if (!PAYMENT_METHODS.includes(value as never)) throw new HttpError(400, 'Payment method is not valid')
  return value as string
}
