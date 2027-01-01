/** Small in-memory fixed-window counter. Enough for one server process. */
export const createLimiter = (max: number, windowMs: number) => {
  const hits = new Map<string, { count: number; resetAt: number }>()

  const current = (key: string) => {
    const now = Date.now()
    if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k)
    const entry = hits.get(key)
    return entry && entry.resetAt > now ? entry : undefined
  }

  return {
    isBlocked: (key: string) => (current(key)?.count ?? 0) >= max,
    hit: (key: string) => {
      const entry = current(key)
      if (entry) entry.count++
      else hits.set(key, { count: 1, resetAt: Date.now() + windowMs })
    },
    clear: (key: string) => { hits.delete(key) },
  }
}
