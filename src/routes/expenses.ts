import { Router } from 'express'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { HttpError, amount, date, optionalText, paymentMethod, text } from '../lib/http'
import { currentUser } from '../middleware/auth'

const router = Router()

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const assertCategory = async (userId: string, id: string) => {
  if (!(await prisma.category.findUnique({ where: { id, userId } }))) {
    throw new HttpError(400, 'That category no longer exists')
  }
  return id
}

router.get('/', async (_req, res) => {
  res.json(await prisma.expense.findMany({
    where: { userId: currentUser(res).id }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  }))
})

router.post('/', async (req, res) => {
  const userId = currentUser(res).id
  const { id } = req.body
  if (id !== undefined && !(typeof id === 'string' && UUID.test(id))) throw new HttpError(400, 'Id is not valid')
  const data = {
    ...(id && { id: id as string }),
    userId,
    description: text(req.body.description, 'Description', 120),
    amount: amount(req.body.amount),
    categoryId: await assertCategory(userId, text(req.body.categoryId, 'Category', 64)),
    date: req.body.date === undefined ? new Date() : date(req.body.date),
    paymentMethod: paymentMethod(req.body.paymentMethod),
    note: optionalText(req.body.note, 'Note', 500),
  }
  try {
    const created = await prisma.expense.create({ data })
    res.status(201).json(created)
  } catch (error) {
    // The app picks the id, so a retry after a lost reply finds the first copy instead of adding a second.
    if (id && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      res.json(await prisma.expense.findUniqueOrThrow({ where: { id, userId } }))
      return
    }
    throw error
  }
})

router.put('/:id', async (req, res) => {
  const userId = currentUser(res).id
  const b = req.body
  res.json(await prisma.expense.update({
    where: { id: req.params.id, userId },
    data: {
      ...(b.description !== undefined && { description: text(b.description, 'Description', 120) }),
      ...(b.amount !== undefined && { amount: amount(b.amount) }),
      ...(b.categoryId !== undefined && { categoryId: await assertCategory(userId, text(b.categoryId, 'Category', 64)) }),
      ...(b.date !== undefined && { date: date(b.date) }),
      ...(b.paymentMethod !== undefined && { paymentMethod: paymentMethod(b.paymentMethod) }),
      ...(b.note !== undefined && { note: optionalText(b.note, 'Note', 500) }),
    },
  }))
})

router.delete('/:id', async (req, res) => {
  await prisma.expense.delete({ where: { id: req.params.id, userId: currentUser(res).id } })
  res.json({ ok: true })
})

export default router
