import { PAYMENT_METHODS } from './http'

export interface CategoryRef { id: string; name: string; icon: string | null; budget?: number | null }
export interface GoalRef { id: string; name: string; kind: string }
export interface HistoryEntry { description: string; categoryId: string }

export interface InterpretedExpense {
  item: string
  amount: number | null
  date: string
  categoryId: string | null
  matchedBy: 'history' | 'ai' | null
  /** Other existing categories that could fit, best first */
  alternatives: string[]
  /** Categories that do not exist yet but would fit */
  newCategories: { name: string; icon: string }[]
  paymentMethod: string | null
  /** The goal or debt the money came from, only when the message says so */
  goalId: string | null
}

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

/** Newest entry wins, so correcting a category once changes what happens next time. */
export const buildHistory = (entries: HistoryEntry[]) => {
  const map = new Map<string, string>()
  for (const e of entries) if (!map.has(key(e.description))) map.set(key(e.description), e.categoryId)
  return map
}

/**
 * "tea 20" or "tea 20, petrol 500" when every item was filed before: no AI needed, so it is instant and
 * costs no quota. Anything else in the message (a date, a new item) makes this return null.
 */
export const fromHistory = (
  message: string, history: Map<string, string>, labels: Map<string, string>, categories: CategoryRef[], today: string,
): InterpretedExpense[] | null => {
  const ids = new Set(categories.map(c => c.id))
  const parts = message.split(/\s*(?:[,;\n]\s+|[;\n]|\band\b)\s*/i).filter(Boolean)
  const items = parts.map(part => {
    const match = part.match(/^(.*?)\s*(?:₹|\brs\.?)?\s*(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d{1,2})?\s*(?:₹|rs\.?|rupees|\/-)?$/i)
    const item = match && key(match[1]!)
    const categoryId = item ? history.get(item) : undefined
    const amount = match ? Number(match[2]!.replace(/,/g, '') + (match[3] ?? '')) : 0
    if (!item || !categoryId || !ids.has(categoryId) || !(amount > 0)) return null
    return {
      item: labels.get(item) ?? item, amount, date: today, categoryId, matchedBy: 'history' as const,
      alternatives: [], newCategories: [], paymentMethod: null, goalId: null,
    }
  })
  return items.length > 0 && items.every(i => i !== null) ? items : null
}

/** The past choices most like this message first, then the most recent ones */
export const relevantHistory = (message: string, history: Map<string, string>, limit = 40) => {
  const words = new Set(key(message).split(/[^\p{L}]+/u).filter(w => w.length > 2))
  const entries = [...history].map(([item, categoryId], i) => ({
    item, categoryId, i, shared: item.split(/[^\p{L}]+/u).filter(w => words.has(w)).length,
  }))
  return entries.sort((a, b) => b.shared - a.shared || a.i - b.i).slice(0, limit).map(({ item, categoryId }) => ({ item, categoryId }))
}

export const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value)
}

/** Never trust the model's output as is: every field is checked against what really exists. */
export const interpret = (
  raw: unknown, categories: CategoryRef[], history: Map<string, string>, today: string, goals: GoalRef[] = [],
): InterpretedExpense[] => {
  const list = Array.isArray(raw) ? raw : []
  const ids = new Set(categories.map(c => c.id))
  const idByName = new Map(categories.map(c => [key(c.name), c.id]))

  return list.slice(0, 20).flatMap(entry => {
    const name = typeof entry?.item === 'string' ? entry.item.trim().slice(0, 120) : ''
    if (!name) return []
    const item = name.charAt(0).toUpperCase() + name.slice(1)

    const amount = typeof entry.amount === 'number' && Number.isFinite(entry.amount) && entry.amount > 0
      ? Math.round(entry.amount * 100) / 100 : null
    const date = isDay(entry.date) && entry.date <= today && entry.date >= '2000-01-01' ? entry.date : today

    const remembered = history.get(key(item))
    const aiId = ids.has(entry.categoryId) ? entry.categoryId as string : null
    const categoryId = remembered && ids.has(remembered) ? remembered : aiId
    const matchedBy = categoryId === null ? null : categoryId === remembered ? 'history' as const : 'ai' as const

    const alternatives = new Set<string>()
    if (aiId) alternatives.add(aiId)
    for (const id of Array.isArray(entry.alternativeIds) ? entry.alternativeIds : []) if (ids.has(id)) alternatives.add(id)

    const newCategories: { name: string; icon: string }[] = []
    for (const s of Array.isArray(entry.newCategories) ? entry.newCategories : []) {
      const name = typeof s?.name === 'string' ? s.name.trim().slice(0, 40) : ''
      if (!name) continue
      const existing = idByName.get(key(name))
      if (existing) alternatives.add(existing) // suggest the one they have, not a duplicate
      else if (!newCategories.some(n => key(n.name) === key(name))) {
        newCategories.push({ name, icon: typeof s.icon === 'string' && s.icon.length <= 16 ? s.icon : '📦' })
      }
    }
    if (categoryId) alternatives.delete(categoryId)

    return [{
      item, amount, date, categoryId, matchedBy,
      alternatives: [...alternatives].slice(0, 4),
      newCategories: newCategories.slice(0, 3),
      paymentMethod: PAYMENT_METHODS.includes(entry.paymentMethod) ? entry.paymentMethod : null,
      goalId: goals.some(g => g.id === entry.goalId) ? entry.goalId : null,
    }]
  })
}
