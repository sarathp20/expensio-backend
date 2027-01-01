import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { createInvite, findInvite, joinHousehold, profileOf, removeMember } from '../lib/household'
import { currentUser, requireAuth } from '../middleware/auth'

const router = Router()

// Open to anyone with the link, so they see who invited them before signing up
router.post('/invite/look', async (req, res) => {
  const { createdBy, expiresAt } = await findInvite(req.body.token)
  res.json({ name: createdBy.name, expiresAt })
})

router.use(requireAuth)

router.post('/invite', async (_req, res) => {
  const user = currentUser(res)
  res.status(201).json(await createInvite(user.householdId, user.id))
})

// Cancels every link that was not used yet
router.delete('/invite', async (_req, res) => {
  await prisma.invite.deleteMany({ where: { householdId: currentUser(res).householdId } })
  res.json({ ok: true })
})

router.post('/join', async (req, res) => {
  const user = currentUser(res)
  await joinHousehold(user.id, user.householdId, req.body.token)
  res.json(await profileOf(user.id))
})

// Your own id leaves
router.delete('/members/:id', async (req, res) => {
  const user = currentUser(res)
  await removeMember(user.householdId, user.id, req.params.id)
  res.json(await profileOf(user.id))
})

export default router
