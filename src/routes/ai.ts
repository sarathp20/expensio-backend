import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { HttpError, text } from '../lib/http'
import { runAgent, type ChatMessage } from '../lib/agent'
import { buildHistory, fromHistory, isDay, type CategoryRef, type HistoryEntry } from '../lib/interpret'
import { readMessage } from '../lib/readMessage'
import { createLimiter } from '../lib/rateLimit'
import { currentUser, optionalAuth, requireAuth } from '../middleware/auth'

const router = Router()

// Demo visitors can try the AI, but not run up the bill.
const demoPerAddress = createLimiter(15, 60 * 60 * 1000)
const demoOverall = createLimiter(200, 24 * 60 * 60 * 1000)

// Anyone can sign up, so one account cannot use the whole AI allowance either.
const perUser = createLimiter(300, 24 * 60 * 60 * 1000)

const demoCategories = (value: unknown): CategoryRef[] =>
  (Array.isArray(value) ? value : []).slice(0, 50).flatMap(c =>
    typeof c?.id === 'string' && typeof c?.name === 'string'
      ? [{ id: c.id.slice(0, 64), name: c.name.slice(0, 40), icon: null, budget: typeof c.budget === 'number' ? c.budget : null }] : [])

const useQuota = (userId: string | null, ip = 'unknown') => {
  if (userId) {
    if (perUser.isBlocked(userId)) throw new HttpError(429, 'You have reached today\'s AI limit. You can still add expenses by hand.')
    perUser.hit(userId)
  } else {
    const address = ip
    if (demoPerAddress.isBlocked(address) || demoOverall.isBlocked('all')) {
      throw new HttpError(429, 'The demo AI limit is used up for now. You can still add expenses by hand.')
    }
    demoPerAddress.hit(address)
    demoOverall.hit('all')
  }
}

router.post('/', optionalAuth, async (req, res) => {
  const userId = res.locals.user ? currentUser(res).id : null
  const message = text(req.body.message, 'Message', 500)
  const today = isDay(req.body.today) ? req.body.today : new Date().toISOString().slice(0, 10)

  let categories: CategoryRef[]
  let past: HistoryEntry[] = []
  if (userId) {
    [categories, past] = await Promise.all([
      prisma.category.findMany({
        where: { userId }, select: { id: true, name: true, icon: true, budget: true }, orderBy: { sortOrder: 'asc' },
      }),
      prisma.expense.findMany({
        where: { userId }, select: { description: true, categoryId: true }, orderBy: { createdAt: 'desc' }, take: 1000,
      }),
    ])
  } else {
    categories = demoCategories(req.body.categories)
  }
  const history = buildHistory(past)
  const labels = new Map(past.map(e => [e.description.trim().toLowerCase().replace(/\s+/g, ' '), e.description]).reverse() as [string, string][])
  const known = fromHistory(message, history, labels, categories, today)
  if (known) return void res.json({ intent: 'expense', items: known })
  useQuota(userId, req.ip)

  res.json(await readMessage(message, categories, history, today))
})

const readMessages = (value: unknown): ChatMessage[] => {
  const list = (Array.isArray(value) ? value : []).slice(-7)
  const messages = list.map(m => ({ role: m?.role === 'assistant' ? 'assistant' as const : 'user' as const, text: text(m?.text, 'Message', 2000) }))
  while (messages[0]?.role === 'assistant') messages.shift()
  if (messages.at(-1)?.role !== 'user') throw new HttpError(400, 'Message is required')
  return messages
}

const dayFormatter = (timeZone: unknown) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: typeof timeZone === 'string' ? timeZone : 'Asia/Kolkata' })
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
  }
}

// The agent reads this user's data and nothing else, and it can only suggest changes, never make them.
router.post('/ask', requireAuth, async (req, res) => {
  const user = currentUser(res)
  const messages = readMessages(req.body.messages)
  const days = dayFormatter(req.body.timeZone)
  const [categories, goals, expenses] = await Promise.all([
    prisma.category.findMany({ where: { userId: user.id }, select: { id: true, name: true, budget: true }, orderBy: { sortOrder: 'asc' } }),
    prisma.goal.findMany({ where: { userId: user.id }, select: { name: true, target: true, saved: true, dueDate: true } }),
    prisma.expense.findMany({ where: { userId: user.id }, orderBy: { date: 'desc' } }),
  ])
  useQuota(user.id, req.ip)
  const { reply, changes } = await runAgent({
    today: days.format(new Date()), monthlyBudget: user.monthlyBudget, categories, goals,
    expenses: expenses.map(({ id, description, amount, date, categoryId, paymentMethod, note }) =>
      ({ id, description, amount, day: days.format(date), categoryId, paymentMethod, note })),
  }, messages)
  res.json({ reply, changes })
})

export default router
