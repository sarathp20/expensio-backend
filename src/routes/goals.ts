import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { deleteMove, moveMoney, withMoves } from '../lib/goals'
import { amount, date, HttpError, optionalText, text } from '../lib/http'
import { isDay } from '../lib/interpret'
import { currentUser, householdOf } from '../middleware/auth'

const router = Router()

const dueDate = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  if (!isDay(value) || value < '2000-01-01' || value > '2100-12-31') throw new HttpError(400, 'Date is not valid')
  return value
}

/** 0 is fine here, unlike for an expense */
const savedAmount = (value: unknown) => (value === undefined || value === 0 ? 0 : amount(value, 'Saved amount'))

router.get('/', async (_req, res) => {
  res.json(await prisma.goal.findMany({ where: { householdId: householdOf(res) }, orderBy: { createdAt: 'asc' }, include: withMoves }))
})

router.post('/', async (req, res) => {
  const { kind = 'save', name, icon, target, saved, dueDate: due } = req.body
  if (kind !== 'save' && kind !== 'debt') throw new HttpError(400, 'Kind is not valid')
  res.status(201).json(await prisma.goal.create({
    data: {
      householdId: householdOf(res),
      kind,
      name: text(name, 'Name', 40),
      icon: optionalText(icon, 'Icon', 16),
      target: amount(target, 'Target'),
      saved: kind === 'debt' ? 0 : savedAmount(saved), // a debt starts at what is owed now
      dueDate: dueDate(due),
    },
    include: withMoves,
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
    include: withMoves,
  }))
})

router.post('/:id/money', async (req, res) => {
  const { amount: change, from } = req.body
  const size = amount(typeof change === 'number' ? Math.abs(change) : change)
  // Below 0 when a debt grew past what it started at
  if (typeof from !== 'number' || !Number.isFinite(from) || Math.abs(from) > 1e9) throw new HttpError(400, 'Saved amount is not valid')
  const when = req.body.date === undefined ? new Date() : date(req.body.date)
  res.json(await moveMoney(householdOf(res), req.params.id, currentUser(res).id, Math.sign(change) * size, from, when))
})

router.delete('/:id/money/:moveId', async (req, res) => {
  res.json(await deleteMove(householdOf(res), req.params.id, req.params.moveId))
})

router.delete('/:id', async (req, res) => {
  await prisma.goal.delete({ where: { id: req.params.id, householdId: householdOf(res) } })
  res.json({ ok: true })
})

export default router
