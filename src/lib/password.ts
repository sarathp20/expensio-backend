import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'crypto'

const PARAMS = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const KEY_LENGTH = 32

const derive = (password: string, salt: Buffer, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, options, (e, key) => e ? reject(e) : resolve(key)))

export const hashPassword = async (password: string) => {
  const salt = randomBytes(16)
  const key = await derive(password, salt, PARAMS)
  return `${salt.toString('base64')}:${key.toString('base64')}`
}

// Checked when the account does not exist, so both cases take equally long.
const decoy = hashPassword(randomBytes(16).toString('hex'))

export const verifyPassword = async (password: string, stored: string | null | undefined) => {
  const [salt, key] = (stored ?? await decoy).split(':') as [string, string]
  const matches = timingSafeEqual(await derive(password, Buffer.from(salt, 'base64'), PARAMS), Buffer.from(key, 'base64'))
  return matches && !!stored
}
