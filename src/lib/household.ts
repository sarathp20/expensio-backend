import { createHash, randomBytes } from 'crypto'
import { Prisma } from '@prisma/client'
import { HttpError } from './http'
import { prisma } from './prisma'
import { STARTER_CATEGORIES, starterCategories } from './starter'

const INVITE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_INVITES = 5
const MAX_MEMBERS = 6
const EXPIRED = 'This link has expired or was already used. Ask for a new one.'

const hash = (token: unknown) => createHash('sha256').update(String(token ?? '')).digest('hex')

/** For creating a user: everyone starts in a household of their own */
export const ownHousehold = () => ({ create: { categories: { create: starterCategories() } } })

/** The user as the app sees them, with the people they share with. Members are listed in the order they joined. */
export const profileOf = async (userId: string) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: {
      household: {
        include: {
          members: { select: { id: true, name: true }, orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }] },
          _count: { select: { invites: { where: { expiresAt: { gt: new Date() } } } } },
        },
      },
    },
  })
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    hasPassword: user.passwordHash !== null,
    homeLayout: user.homeLayout,
    monthlyBudget: user.household.monthlyBudget,
    reviewedMonth: user.household.reviewedMonth,
    householdId: user.householdId,
    members: user.household.members,
    openInvites: user.household._count.invites,
  }
}

/** Changes to who is in a household happen one at a time. Always in the same order, so two can't block each other. */
const inTurn = <T>(ids: string[], work: (tx: Prisma.TransactionClient) => Promise<T>) =>
  prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" IN (${Prisma.join([...ids].sort())}) ORDER BY "id" FOR UPDATE`
    return work(tx)
  }, { maxWait: 10_000, timeout: 20_000 })

export const createInvite = async (householdId: string, createdById: string) => {
  const token = randomBytes(32).toString('base64url')
  return inTurn([householdId], async tx => {
    await tx.invite.deleteMany({ where: { householdId, expiresAt: { lte: new Date() } } })
    if (await tx.invite.count({ where: { householdId } }) >= MAX_INVITES) {
      throw new HttpError(429, `You already have ${MAX_INVITES} links waiting. Cancel them first.`)
    }
    const { expiresAt } = await tx.invite.create({
      data: { tokenHash: hash(token), householdId, createdById, expiresAt: new Date(Date.now() + INVITE_MS) },
    })
    return { token, expiresAt }
  })
}

export const findInvite = async (token: unknown) => {
  const invite = await prisma.invite.findUnique({
    where: { tokenHash: hash(token) }, include: { createdBy: { select: { name: true } } },
  })
  if (!invite || invite.expiresAt <= new Date()) throw new HttpError(404, EXPIRED)
  return invite
}

/** from is null for rows from before accounts. Same name, same category: the one already there is kept, with its budget. */
export const moveCategories = async (tx: Prisma.TransactionClient, from: string | null, to: string) => {
  await tx.$executeRaw`
    UPDATE "Expense" e SET "categoryId" = kept."id"
    FROM "Category" mine JOIN "Category" kept ON kept."householdId" = ${to} AND lower(kept."name") = lower(mine."name")
    WHERE mine."householdId" IS NOT DISTINCT FROM ${from} AND e."categoryId" = mine."id"`
  await tx.$executeRaw`
    DELETE FROM "Category" mine USING "Category" kept
    WHERE mine."householdId" IS NOT DISTINCT FROM ${from} AND kept."householdId" = ${to} AND lower(kept."name") = lower(mine."name")`
  const last = await tx.category.aggregate({ where: { householdId: to }, _max: { sortOrder: true } })
  await tx.category.updateMany({
    where: { householdId: from }, data: { householdId: to, sortOrder: { increment: (last._max.sortOrder ?? -1) + 1 } },
  })
}

/** Moves the user into the household of the invite, with everything they have. */
export const joinHousehold = async (userId: string, from: string, token: unknown) => {
  const { id, householdId: to } = await findInvite(token)
  if (to === from) throw new HttpError(409, 'This is your own link. Send it to the person you want to share with.')
  await inTurn([from, to], async tx => {
    if ((await tx.invite.deleteMany({ where: { id } })).count === 0) throw new HttpError(404, EXPIRED)
    if (await tx.user.count({ where: { householdId: to } }) >= MAX_MEMBERS) {
      throw new HttpError(409, `At most ${MAX_MEMBERS} people can share.`)
    }
    const { count } = await tx.user.updateMany({ where: { id: userId, householdId: from }, data: { householdId: to, joinedAt: new Date() } })
    if (count === 0) throw new HttpError(409, 'You have already joined. Reload the app.')
    if (await tx.user.count({ where: { householdId: from } }) > 0) {
      throw new HttpError(409, 'You already share with someone. Stop sharing with them first.')
    }

    // Starter categories they never used are only clutter
    await tx.category.deleteMany({
      where: { householdId: from, budget: null, name: { in: STARTER_CATEGORIES.map(c => c.name) }, expenses: { none: {} } },
    })
    await moveCategories(tx, from, to)
    await tx.expense.updateMany({ where: { householdId: from }, data: { householdId: to } })
    await tx.goal.updateMany({ where: { householdId: from }, data: { householdId: to } })
    await tx.household.delete({ where: { id: from } })
  })
}

/** Takes someone out, by themselves or by a member who was there before them. Everything shared stays behind. */
export const removeMember = (householdId: string, by: string, memberId: string) =>
  inTurn([householdId], async tx => {
    const members = await tx.user.findMany({
      where: { householdId }, select: { id: true }, orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    })
    const place = (id: string) => members.findIndex(m => m.id === id)
    if (place(by) === -1 || place(memberId) === -1) throw new HttpError(404, 'They no longer share with you')
    if (members.length === 1) throw new HttpError(409, 'You are not sharing with anyone')
    if (place(memberId) < place(by)) throw new HttpError(403, 'Only someone who was here before them can remove them')
    const { id } = await tx.household.create({ data: ownHousehold().create })
    await tx.user.update({ where: { id: memberId }, data: { householdId: id, joinedAt: new Date() } })
    await tx.invite.deleteMany({ where: { householdId } }) // or they could come straight back
  })

/** What they share stays with the others. The last one takes everything with them. */
export const deleteUser = (userId: string, householdId: string) =>
  inTurn([householdId], async tx => {
    await tx.user.delete({ where: { id: userId, householdId } })
    if (await tx.user.count({ where: { householdId } }) === 0) await tx.household.delete({ where: { id: householdId } })
  })
