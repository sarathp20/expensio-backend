import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { amount, HttpError, optionalText, text } from '../lib/http'
import { isDay } from '../lib/interpret'
import { householdOf } from '../middleware/auth'

const router = Router()

const round = (n: number) => Math.round(n * 100) / 100

const dueDate = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  if (!isDay(value) || value < '2000-01-01' || value > '2100-12-31') throw new HttpError(400, 'Date is not valid')
  return value
}

/** 0 is fine here, unlike for an expense */
const savedAmount = (value: unknown) => (value === undefined || value === 0 ? 0 : amount(value, 'Saved amount'))

router.get('/', async (_req, res) => {
  res.json(await prisma.goal.findMany({ where: { householdId: householdOf(res) }, orderBy: { createdAt: 'asc' } }))
})

router.post('/', async (req, res) => {
  const { name, icon, target, saved, dueDate: due } = req.body
  res.status(201).json(await prisma.goal.create({
    data: {
      householdId: householdOf(res),
      name: text(name, 'Name', 40),
      icon: optionalText(icon, 'Icon', 16),
      target: amount(target, 'Target'),
      saved: savedAmount(saved),
      dueDate: dueDate(due),
    },
  }))
})

router.put('/:id', async (req, res) => {
  const { name, icon, target, dueDate: due } = req.body
  res.json(await prisma.goal.update({
    where: { id: req.params.id, householdId: householdOf(res) },
    data: {
      ...(name !== undefined && { name: text(name, 'Name', 40) }),
      ...(icon !== undefined && { icon: optionalText(icon, 'Icon', 16) }),
      ...(target !== undefined && { target: amount(target, 'Target') }),
      ...(due !== undefined && { dueDate: dueDate(due) }),
    },
  }))
})

// Adds money, or takes it out when negative. `from` is the amount the app was showing: if it no longer
// matches, this is a repeat of a request that got through, or another device was first.
router.post('/:id/money', async (req, res) => {
  const where = { id: req.params.id, householdId: householdOf(res) }
  const { amount: change, from } = req.body
  const size = amount(typeof change === 'number' ? Math.abs(change) : change)
  const saved = round(savedAmount(from) + Math.sign(change) * size)
  if (saved < 0) throw new HttpError(400, 'There is not that much in this goal')
  savedAmount(saved)
  const { count } = await prisma.goal.updateMany({ where: { ...where, saved: from }, data: { saved } })
  const goal = await prisma.goal.findUniqueOrThrow({ where })
  if (count === 0) throw new HttpError(409, 'The saved amount had already changed. Check it and try again.')
  res.json(goal)
})

router.delete('/:id', async (req, res) => {
  await prisma.goal.delete({ where: { id: req.params.id, householdId: householdOf(res) } })
  res.json({ ok: true })
})

export default router
