/** What a new account starts with, so the AI has something to match against. */
export const STARTER_CATEGORIES = [
  { name: 'Food & Dining', icon: '🍽️' },
  { name: 'Groceries', icon: '🛒' },
  { name: 'Transport', icon: '🚗' },
  { name: 'Shopping', icon: '🛍️' },
  { name: 'Bills & Utilities', icon: '💡' },
  { name: 'Health', icon: '💊' },
  { name: 'Entertainment', icon: '🎬' },
]

export const starterCategories = () => STARTER_CATEGORIES.map((c, sortOrder) => ({ ...c, sortOrder }))
