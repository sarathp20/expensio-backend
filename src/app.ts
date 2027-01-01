import express, { type ErrorRequestHandler } from 'express'
import cors from 'cors'
import { Prisma } from '@prisma/client'
import { HttpError } from './lib/http'
import { requireAuth } from './middleware/auth'
import authRoutes from './routes/auth'
import categoryRoutes from './routes/categories'
import expenseRoutes from './routes/expenses'
import goalRoutes from './routes/goals'
import householdRoutes from './routes/household'
import aiRoutes from './routes/ai'

const DEFAULT_ORIGINS = 'https://expensio-frontend-two.vercel.app,http://localhost:5173'

const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message })
  } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
    res.status(404).json({ error: 'Not found. It may already be deleted.' })
  } else if (typeof error?.status === 'number' && error.status < 500) {
    res.status(error.status).json({ error: 'The request was not valid' })
  } else {
    console.error(error)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}

export const createApp = () => {
  const app = express()
  app.set('trust proxy', 'loopback') // nginx runs on the same machine
  app.disable('x-powered-by')
  app.use(cors({ origin: (process.env.CORS_ORIGINS ?? DEFAULT_ORIGINS).split(',').map(o => o.trim()) }))
  app.use(express.json({ limit: '100kb' }))
  app.use((req, _res, next) => { req.body ??= {}; next() })

  app.get('/', (_req, res) => { res.json({ message: 'Expensio API running' }) })
  app.use('/auth', authRoutes)
  app.use('/household', householdRoutes)
  app.use('/ai', aiRoutes) // signed-in and demo use; limits itself
  app.use('/categories', requireAuth, categoryRoutes)
  app.use('/expenses', requireAuth, expenseRoutes)
  app.use('/goals', requireAuth, goalRoutes)
  app.use((_req, res) => { res.status(404).json({ error: 'Not found' }) })
  app.use(handleError)
  return app
}
