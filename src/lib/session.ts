import { createHash, createHmac, timingSafeEqual } from 'crypto'

const SESSION_MS = 60 * 24 * 60 * 60 * 1000

/** Called at startup so a missing secret stops the server instead of leaving it open. */
export const assertAuthConfigured = () => {
  if ((process.env.AUTH_SECRET ?? '').length < 32) {
    throw new Error('AUTH_SECRET must be set to 32 or more characters (openssl rand -hex 32)')
  }
}

const digest = (value: string) => createHash('sha256').update(value).digest()

const sign = (payload: string) => {
  assertAuthConfigured()
  return createHmac('sha256', process.env.AUTH_SECRET!).update(payload).digest('base64url')
}

export const createToken = (user: { id: string; sessionVersion: number }) => {
  const payload = `${user.id}.${user.sessionVersion}.${Date.now() + SESSION_MS}`
  return `${payload}.${sign(payload)}`
}

export const readToken = (token: string | undefined) => {
  const [userId, version, expires, signature, extra] = token?.split('.') ?? []
  if (!userId || !version || !expires || !signature || extra !== undefined) return null
  if (!timingSafeEqual(digest(signature), digest(sign(`${userId}.${version}.${expires}`)))) return null
  return Number(expires) > Date.now() ? { userId, sessionVersion: Number(version) } : null
}
