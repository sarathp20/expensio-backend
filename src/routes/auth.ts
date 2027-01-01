import { Router } from 'express'
import { OAuth2Client, type TokenPayload } from 'google-auth-library'
import { Prisma, type User } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { HttpError, optionalAmount, text } from '../lib/http'
import { hashPassword, verifyPassword } from '../lib/password'
import { createLimiter } from '../lib/rateLimit'
import { createToken } from '../lib/session'
import { starterCategories } from '../lib/starter'
import { currentUser, requireAuth } from '../middleware/auth'

const router = Router()
const google = new OAuth2Client()

const MINUTES = 60 * 1000
const failuresPerEmail = createLimiter(10, 15 * MINUTES)
const failuresPerAddress = createLimiter(30, 15 * MINUTES)
const signupsPerAddress = createLimiter(10, 60 * MINUTES)
const googlePerAddress = createLimiter(30, 15 * MINUTES)

const publicUser = (user: User) => ({
  email: user.email,
  name: user.name,
  hasPassword: user.passwordHash !== null,
  monthlyBudget: user.monthlyBudget,
  homeLayout: user.homeLayout,
  reviewedMonth: user.reviewedMonth,
})

const session = (user: User) => ({ token: createToken(user), user: publicUser(user) })

const readEmail = (value: unknown) => {
  const email = text(value, 'Email', 254).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address')
  return email
}

const readNewPassword = (value: unknown, email: string) => {
  if (typeof value !== 'string' || value.length < 8) throw new HttpError(400, 'Use a password with at least 8 characters')
  if (value.length > 128) throw new HttpError(400, 'Use a password with 128 characters or fewer')
  if (value.toLowerCase() === email) throw new HttpError(400, 'Your password cannot be your email')
  return value
}

const isTaken = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'

// The client ID is public by design; the app needs it to show Google's button.
router.get('/config', (_req, res) => {
  res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || null })
})

router.post('/signup', async (req, res) => {
  const address = req.ip ?? 'unknown'
  const name = text(req.body.name, 'Name', 60)
  const email = readEmail(req.body.email)
  const password = readNewPassword(req.body.password, email)
  if (signupsPerAddress.isBlocked(address)) throw new HttpError(429, 'Too many sign-ups from here. Try again later.')
  signupsPerAddress.hit(address)
  try {
    const user = await prisma.user.create({
      data: { name, email, passwordHash: await hashPassword(password), categories: { create: starterCategories() } },
    })
    res.status(201).json(session(user))
  } catch (error) {
    if (isTaken(error)) throw new HttpError(409, 'That email already has an account. Log in instead.')
    throw error
  }
})

router.post('/login', async (req, res) => {
  const address = req.ip ?? 'unknown'
  const email = readEmail(req.body.email)
  const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 128) : ''
  if (failuresPerEmail.isBlocked(email) || failuresPerAddress.isBlocked(address)) {
    throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.')
  }
  const user = await prisma.user.findUnique({ where: { email } })
  if (!(await verifyPassword(password, user?.passwordHash)) || !user) {
    failuresPerEmail.hit(email)
    failuresPerAddress.hit(address)
    throw new HttpError(401, 'Email or password is incorrect')
  }
  failuresPerEmail.clear(email)
  res.json(session(user))
})

router.post('/google', async (req, res) => {
  const audience = process.env.GOOGLE_CLIENT_ID
  if (!audience) throw new HttpError(404, 'Google sign-in is not set up')
  const address = req.ip ?? 'unknown'
  if (googlePerAddress.isBlocked(address)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.')
  googlePerAddress.hit(address)

  let payload: TokenPayload | undefined
  try {
    // Checks Google's signature, the expiry, and that the token was issued for this app.
    payload = (await google.verifyIdToken({ idToken: String(req.body.credential ?? ''), audience })).getPayload()
  } catch {
    throw new HttpError(401, 'Google sign-in failed. Please try again.')
  }
  if (!payload?.email || !payload.email_verified) throw new HttpError(401, 'Your Google email is not verified')
  const email = payload.email.toLowerCase()

  const known = await prisma.user.findUnique({ where: { googleId: payload.sub } })
  if (known) return void res.json(session(known))

  const sameEmail = await prisma.user.findUnique({ where: { email } })
  if (sameEmail?.googleId) throw new HttpError(409, 'That email is linked to a different Google account')
  if (sameEmail) {
    // We never checked who chose this password; Google just proved who owns the email. Drop the
    // password and old sessions, so nobody who signed up with someone else's email keeps access.
    const linked = await prisma.user.update({
      where: { id: sameEmail.id },
      data: { googleId: payload.sub, passwordHash: null, sessionVersion: { increment: 1 } },
    })
    return void res.json({ ...session(linked), passwordRemoved: sameEmail.passwordHash !== null })
  }

  const user = await prisma.user.create({
    data: {
      email, googleId: payload.sub,
      name: (payload.name?.trim() || email.split('@')[0]!).slice(0, 60),
      categories: { create: starterCategories() },
    },
  })
  res.status(201).json(session(user))
})

router.use(requireAuth)

router.get('/me', (_req, res) => { res.json(publicUser(currentUser(res))) })

router.put('/me', async (req, res) => {
  const { name, monthlyBudget, homeLayout, reviewedMonth } = req.body
  if (reviewedMonth !== undefined && !/^20\d\d-(0[1-9]|1[0-2])$/.test(String(reviewedMonth))) throw new HttpError(400, 'Month is not valid')
  if (homeLayout !== undefined) {
    const valid = Array.isArray(homeLayout) && homeLayout.length <= 20 &&
      homeLayout.every(s => typeof s?.id === 'string' && s.id.length <= 30 && typeof s?.visible === 'boolean')
    if (!valid) throw new HttpError(400, 'Layout is not valid')
  }
  const user = await prisma.user.update({
    where: { id: currentUser(res).id },
    data: {
      ...(name !== undefined && { name: text(name, 'Name', 60) }),
      ...(monthlyBudget !== undefined && { monthlyBudget: optionalAmount(monthlyBudget, 'Budget') }),
      ...(reviewedMonth !== undefined && { reviewedMonth: String(reviewedMonth) }),
      ...(homeLayout !== undefined && {
        homeLayout: homeLayout.map((s: { id: string; visible: boolean }) => ({ id: s.id, visible: s.visible })),
      }),
    },
  })
  res.json(publicUser(user))
})

// Also how a Google-only account adds a password. Signs out every other device.
router.put('/password', async (req, res) => {
  const user = currentUser(res)
  if (user.passwordHash) {
    if (failuresPerEmail.isBlocked(user.email)) throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.')
    if (!(await verifyPassword(String(req.body.currentPassword ?? '').slice(0, 128), user.passwordHash))) {
      failuresPerEmail.hit(user.email)
      throw new HttpError(400, 'Your current password is incorrect')
    }
  }
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword(readNewPassword(req.body.newPassword, user.email)),
      sessionVersion: { increment: 1 },
    },
  })
  res.json(session(updated))
})

router.post('/logout-all', async (_req, res) => {
  await prisma.user.update({ where: { id: currentUser(res).id }, data: { sessionVersion: { increment: 1 } } })
  res.json({ ok: true })
})

router.delete('/me', async (req, res) => {
  const user = currentUser(res)
  if (String(req.body.email ?? '').trim().toLowerCase() !== user.email) {
    throw new HttpError(400, 'Type your account email to confirm')
  }
  await prisma.$transaction([
    prisma.expense.deleteMany({ where: { userId: user.id } }),
    prisma.category.deleteMany({ where: { userId: user.id } }),
    prisma.user.delete({ where: { id: user.id } }),
  ])
  res.json({ ok: true })
})

export default router
