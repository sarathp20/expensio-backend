import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

const pooledUrl = () => {
  const raw = process.env.DATABASE_URL
  if (!raw) throw new Error('DATABASE_URL is not set')
  const url = new URL(raw)
  url.searchParams.set('connection_limit', '5')
  url.searchParams.set('pool_timeout', '15')
  return url.toString()
}

export const prisma = globalForPrisma.prisma ?? new PrismaClient({
  datasources: { db: { url: pooledUrl() } },
})

globalForPrisma.prisma = prisma
