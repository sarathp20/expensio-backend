import type { Prisma } from '@prisma/client'
import { HttpError } from './http'
import { prisma } from './prisma'

type Db = Prisma.TransactionClient | typeof prisma

const round = (n: number) => Math.round(n * 100) / 100
const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

/** What expenses took out of a goal. `except` leaves one out: the expense being changed, or sent again. */
export const spentFrom = async (goalId: string, db: Db = prisma, except?: string) => {
  const { _sum } = await db.expense.aggregate({ where: { goalId, ...(except && { id: { not: except } }) }, _sum: { amount: true } })
  return round(_sum.amount ?? 0)
}

/** Savings can't pay for more than they hold. A debt can always grow. */
export const assertGoalCovers = async (householdId: string, goalId: string, amount: number, except?: string) => {
  const goal = await prisma.goal.findUnique({ where: { id: goalId, householdId } })
  if (!goal) throw new HttpError(400, 'That goal no longer exists')
  if (goal.kind === 'debt') return
  const available = round(goal.saved - await spentFrom(goalId, prisma, except))
  if (amount > available) throw new HttpError(400, `There is only ${rupees(Math.max(0, available))} in ${goal.name}.`)
}

/**
 * Puts money in, or takes it out when negative. `from` is the saved amount the app was showing: if it no longer
 * matches, this is a repeat of a request that got through, or another device was first.
 */
export const moveMoney = (householdId: string, goalId: string, userId: string, change: number, from: number, date: Date) =>
  prisma.$transaction(async tx => {
    const where = { id: goalId, householdId }
    const goal = await tx.goal.findUniqueOrThrow({ where })
    const saved = round(from + change)
    const balance = round(saved - await spentFrom(goalId, tx))
    // Checked first, or a repeat would read as "not that much" instead of "already done"
    if (goal.saved === from) {
      if (goal.kind === 'save' && change < 0 && balance < 0) throw new HttpError(400, 'There is not that much in this goal')
      if (goal.kind === 'debt' && change > 0 && balance > goal.target) throw new HttpError(400, `You only owe ${rupees(Math.max(0, round(goal.target - balance + change)))}.`)
    }
    const { count } = await tx.goal.updateMany({ where: { ...where, saved: from }, data: { saved } })
    if (count === 0) throw new HttpError(409, 'The amount had already changed. Check it and try again.')
    await tx.goalMove.create({ data: { goalId, userId, amount: change, date } })
    return tx.goal.findUniqueOrThrow({ where, include: withMoves })
  })

/** Takes back something entered by mistake */
export const deleteMove = (householdId: string, goalId: string, moveId: string) =>
  prisma.$transaction(async tx => {
    const where = { id: goalId, householdId }
    const goal = await tx.goal.findUniqueOrThrow({ where })
    const { amount } = await tx.goalMove.delete({ where: { id: moveId, goalId } })
    const saved = round(goal.saved - amount)
    const balance = round(saved - await spentFrom(goalId, tx))
    if (goal.kind === 'save' && amount > 0 && balance < 0) throw new HttpError(400, 'Some of this money was already used. Change that first.')
    if (goal.kind === 'debt' && amount < 0 && balance > goal.target) throw new HttpError(400, 'Then more would be paid back than you owed. Delete a payment first.')
    const { count } = await tx.goal.updateMany({ where: { ...where, saved: goal.saved }, data: { saved } })
    if (count === 0) throw new HttpError(409, 'The amount had already changed. Check it and try again.')
    return tx.goal.findUniqueOrThrow({ where, include: withMoves })
  })

export const withMoves = {
  moves: { select: { id: true, amount: true, userId: true, date: true }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] },
} satisfies Prisma.GoalInclude
