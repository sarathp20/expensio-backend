import { Router } from 'express'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { assertGoalCovers } from '../lib/goals'
import { HttpError, amount, date, optionalText, paymentMethod, text } from '../lib/http'
import { currentUser, householdOf } from '../middleware/auth'

const router = Router()

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const assertCategory = async (householdId: string, id: string) => {
  if (!(await prisma.category.findUnique({ where: { id, householdId } }))) {
    throw new HttpError(400, 'That category no longer exists')
  }
  return id
}

router.get('/', async (_req, res) => {
  res.json(await prisma.expense.findMany({
    where: { householdId: householdOf(res) }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  }))
})

/** Who added it. The app names someone else only when undoing a delete; anyone not in the household is left out. */
const addedBy = async (householdId: string, self: string, value: unknown) => {
  if (value === undefined || value === self) return self
  const member = typeof value === 'string' && await prisma.user.findUnique({ where: { id: value, householdId } })
  return member ? member.id : null
}

const goalIdOf = (value: unknown) => optionalText(value, 'Goal', 64)

router.post('/', async (req, res) => {
  const householdId = householdOf(res)
  const { id } = req.body
  if (id !== undefined && !(typeof id === 'string' && UUID.test(id))) throw new HttpError(400, 'Id is not valid')
  const data = {
    ...(id && { id: id as string }),
    householdId,
    userId: await addedBy(householdId, currentUser(res).id, req.body.userId),
    description: text(req.body.description, 'Description', 120),
    amount: amount(req.body.amount),
    categoryId: await assertCategory(householdId, text(req.body.categoryId, 'Category', 64)),
    date: req.body.date === undefined ? new Date() : date(req.body.date),
    paymentMethod: paymentMethod(req.body.paymentMethod),
    note: optionalText(req.body.note, 'Note', 500),
    goalId: goalIdOf(req.body.goalId),
  }
  if (data.goalId) await assertGoalCovers(householdId, data.goalId, data.amount, data.id)
  try {
    const created = await prisma.expense.create({ data })
    res.status(201).json(created)
  } catch (error) {
    // The app picks the id, so a retry after a lost reply finds the first copy instead of adding a second.
    if (id && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      res.json(await prisma.expense.findUniqueOrThrow({ where: { id, householdId } }))
      return
    }
    throw error
  }
})

router.put('/:id', async (req, res) => {
  const householdId = householdOf(res)
  const b = req.body
  const where = { id: req.params.id, householdId }
  if (b.goalId !== undefined || b.amount !== undefined) {
    const before = await prisma.expense.findUniqueOrThrow({ where })
    const goalId = b.goalId === undefined ? before.goalId : goalIdOf(b.goalId)
    const size = b.amount === undefined ? before.amount : amount(b.amount)
    // Making it smaller always helps, even if the goal was overdrawn from another phone
    if (goalId && (goalId !== before.goalId || size > before.amount)) await assertGoalCovers(householdId, goalId, size, before.id)
  }
  res.json(await prisma.expense.update({
    where,
    data: {
      ...(b.description !== undefined && { description: text(b.description, 'Description', 120) }),
      ...(b.amount !== undefined && { amount: amount(b.amount) }),
      ...(b.categoryId !== undefined && { categoryId: await assertCategory(householdId, text(b.categoryId, 'Category', 64)) }),
      ...(b.date !== undefined && { date: date(b.date) }),
      ...(b.paymentMethod !== undefined && { paymentMethod: paymentMethod(b.paymentMethod) }),
      ...(b.note !== undefined && { note: optionalText(b.note, 'Note', 500) }),
      ...(b.goalId !== undefined && { goalId: goalIdOf(b.goalId) }),
    },
  }))
})

router.delete('/:id', async (req, res) => {
  await prisma.expense.delete({ where: { id: req.params.id, householdId: householdOf(res) } })
  res.json({ ok: true })
})

export default router
