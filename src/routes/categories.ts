import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { HttpError, optionalAmount, optionalText, text } from '../lib/http'
import { currentUser } from '../middleware/auth'

const router = Router()

const byOrder = [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }]

const assertNameFree = async (userId: string, name: string, exceptId?: string) => {
  const clash = await prisma.category.findFirst({
    where: { userId, name: { equals: name, mode: 'insensitive' }, ...(exceptId && { id: { not: exceptId } }) },
  })
  if (clash) throw new HttpError(409, `You already have a category called ${clash.name}`)
}

router.get('/', async (_req, res) => {
  res.json(await prisma.category.findMany({ where: { userId: currentUser(res).id }, orderBy: byOrder }))
})

router.post('/', async (req, res) => {
  const userId = currentUser(res).id
  const name = text(req.body.name, 'Name', 40)
  await assertNameFree(userId, name)
  const last = await prisma.category.aggregate({ where: { userId }, _max: { sortOrder: true } })
  res.status(201).json(await prisma.category.create({
    data: {
      userId,
      name,
      icon: optionalText(req.body.icon, 'Icon', 16),
      budget: req.body.budget === undefined ? null : optionalAmount(req.body.budget, 'Budget'),
      sortOrder: (last._max.sortOrder ?? -1) + 1,
    },
  }))
})

// Must stay above '/:id'
router.put('/order', async (req, res) => {
  const userId = currentUser(res).id
  const ids: unknown = req.body.ids
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every(id => typeof id === 'string') || new Set(ids).size !== ids.length) {
    throw new HttpError(400, 'Order is not valid')
  }
  // updateMany ignores ids that are not theirs or were deleted on another device
  await prisma.$transaction(ids.map((id: string, sortOrder) =>
    prisma.category.updateMany({ where: { id, userId }, data: { sortOrder } })))
  res.json({ ok: true })
})

router.put('/:id', async (req, res) => {
  const userId = currentUser(res).id
  const { name, icon, budget } = req.body
  if (name !== undefined) await assertNameFree(userId, text(name, 'Name', 40), req.params.id)
  res.json(await prisma.category.update({
    where: { id: req.params.id, userId },
    data: {
      ...(name !== undefined && { name: text(name, 'Name', 40) }),
      ...(icon !== undefined && { icon: optionalText(icon, 'Icon', 16) }),
      ...(budget !== undefined && { budget: optionalAmount(budget, 'Budget') }),
    },
  }))
})

// ?moveTo=<id> keeps the expenses by moving them; without it they are deleted too.
router.delete('/:id', async (req, res) => {
  const userId = currentUser(res).id
  const { id } = req.params
  const moveTo = req.query.moveTo
  if (moveTo !== undefined) {
    if (typeof moveTo !== 'string' || moveTo === id || !(await prisma.category.findUnique({ where: { id: moveTo, userId } }))) {
      throw new HttpError(400, 'Choose another category to move the expenses to')
    }
  }
  await prisma.$transaction([
    typeof moveTo === 'string'
      ? prisma.expense.updateMany({ where: { categoryId: id, userId }, data: { categoryId: moveTo } })
      : prisma.expense.deleteMany({ where: { categoryId: id, userId } }),
    prisma.category.delete({ where: { id, userId } }),
  ])
  res.json({ ok: true })
})

export default router
