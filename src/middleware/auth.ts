import type { RequestHandler, Response } from 'express'
import type { User } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { HttpError } from '../lib/http'
import { readToken } from '../lib/session'

/** The signed-in user. Only call it behind requireAuth. */
export const currentUser = (res: Response): User => {
  if (!res.locals.user) throw new HttpError(401, 'Please sign in')
  return res.locals.user
}

/** Whose data they see and change: their own, shared with everyone in the household */
export const householdOf = (res: Response) => currentUser(res).householdId

export const requireAuth: RequestHandler = async (req, res, next) => {
  const session = readToken(req.headers.authorization?.replace(/^Bearer /, ''))
  const user = session && await prisma.user.findUnique({ where: { id: session.userId } })
  if (!user || user.sessionVersion !== session.sessionVersion) throw new HttpError(401, 'Please sign in again')
  res.locals.user = user
  next()
}

/** Lets demo visitors through, but a bad or expired session still has to sign in again. */
export const optionalAuth: RequestHandler = (req, res, next) =>
  req.headers.authorization ? requireAuth(req, res, next) : next()
