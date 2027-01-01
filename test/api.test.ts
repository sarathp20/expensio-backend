import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { OAuth2Client } from 'google-auth-library'

// These tests write and delete rows, so never let them near a real database.
const host = new URL(process.env.DATABASE_URL ?? 'postgresql://unset').hostname
if (host !== 'localhost') throw new Error(`Refusing to run against ${host}. Point DATABASE_URL at a local database.`)
process.env.AUTH_SECRET = 'x'.repeat(40)
process.env.GOOGLE_CLIENT_ID = 'test-client'

// Stands in for Google's signature check; the credential is the token contents as JSON.
OAuth2Client.prototype.verifyIdToken = (async ({ idToken }: { idToken: string }) => {
  const payload = JSON.parse(idToken)
  return { getPayload: () => payload }
}) as never

let server: Server, url: string
let prisma: typeof import('../src/lib/prisma').prisma

before(async () => {
  prisma = (await import('../src/lib/prisma')).prisma
  await prisma.user.deleteMany()
  const { createApp } = await import('../src/app')
  server = createApp().listen(0)
  await new Promise(r => server.once('listening', r))
  url = `http://localhost:${(server.address() as AddressInfo).port}`
})
after(async () => { server.close(); await prisma.$disconnect() })

const call = async (method: string, path: string, body?: unknown, token?: string, address?: string) => {
  const res = await fetch(url + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...(address && { 'X-Forwarded-For': address }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: await res.json() as any }
}
// Each from its own address, or the sign-up limit would stop the later tests
let addresses = 0
const signup = async (email: string) =>
  (await call('POST', '/auth/signup', { name: 'Test', email, password: 'correct horse' }, undefined, `10.0.0.${++addresses}`)).body.token as string

test('data needs a session, and a forged or edited token fails', async () => {
  for (const path of ['/expenses', '/categories', '/auth/me']) assert.equal((await call('GET', path)).status, 401)
  const token = await signup('forge@test.dev')
  assert.equal((await call('GET', '/expenses', undefined, token)).status, 200)
  const [, ...rest] = token.split('.')
  assert.equal((await call('GET', '/expenses', undefined, ['someone', ...rest].join('.'))).status, 401)
  assert.equal((await call('POST', '/ai', { message: 'x 1' }, 'bad')).status, 401)
})

test('sign up, log in, and the errors around them', async () => {
  const made = await call('POST', '/auth/signup', { name: 'Ana', email: 'Ana@Test.dev', password: 'correct horse' })
  assert.equal(made.status, 201)
  assert.equal(made.body.user.email, 'ana@test.dev')
  assert.ok(!JSON.stringify(made.body).includes('passwordHash'))
  assert.equal((await call('POST', '/auth/signup', { name: 'Ana', email: 'ana@test.dev', password: 'correct horse' })).status, 409)
  assert.equal((await call('POST', '/auth/signup', { name: 'B', email: 'b@test.dev', password: 'short' })).status, 400)
  assert.equal((await call('POST', '/auth/login', { email: 'ANA@test.dev', password: 'correct horse' })).status, 200)
  const wrong = await call('POST', '/auth/login', { email: 'ana@test.dev', password: 'wrong horse' })
  const unknown = await call('POST', '/auth/login', { email: 'nobody@test.dev', password: 'wrong horse' })
  assert.deepEqual([wrong.status, unknown.status], [401, 401])
  assert.equal(wrong.body.error, unknown.body.error)
})

test('repeated wrong passwords are blocked', async () => {
  await signup('locked@test.dev')
  for (let i = 0; i < 10; i++) await call('POST', '/auth/login', { email: 'locked@test.dev', password: 'nope nope' })
  assert.equal((await call('POST', '/auth/login', { email: 'locked@test.dev', password: 'correct horse' })).status, 429)
})

test('one user cannot see or change another user\'s data', async () => {
  const [a, b] = [await signup('a@test.dev'), await signup('b2@test.dev')]
  const [catA] = (await call('GET', '/categories', undefined, a)).body
  const [catB] = (await call('GET', '/categories', undefined, b)).body
  const id = crypto.randomUUID()
  const mine = { id, description: 'Secret', amount: 10, categoryId: catA.id }
  assert.equal((await call('POST', '/expenses', mine, a)).status, 201)

  assert.deepEqual((await call('GET', '/expenses', undefined, b)).body, [])
  assert.equal((await call('PUT', `/expenses/${id}`, { amount: 1 }, b)).status, 404)
  assert.equal((await call('DELETE', `/expenses/${id}`, undefined, b)).status, 404)
  assert.equal((await call('POST', '/expenses', { ...mine, categoryId: catB.id }, b)).status, 404)
  assert.equal((await call('POST', '/expenses', { description: 'x', amount: 1, categoryId: catA.id }, b)).status, 400)
  assert.equal((await call('PUT', `/categories/${catA.id}`, { name: 'Hacked' }, b)).status, 404)
  assert.equal((await call('DELETE', `/categories/${catA.id}`, undefined, b)).status, 404)
  assert.equal((await call('DELETE', `/categories/${catB.id}?moveTo=${catA.id}`, undefined, b)).status, 400)
  await call('PUT', '/categories/order', { ids: [catB.id, catA.id] }, b)

  const after = (await call('GET', '/expenses', undefined, a)).body
  assert.equal(after.length, 1)
  assert.equal(after[0].amount, 10)
  assert.equal((await call('GET', '/categories', undefined, a)).body[0].id, catA.id)
})

test('expenses: checks, retry without a duplicate, edit, delete', async () => {
  const t = await signup('exp@test.dev')
  const cats = (await call('GET', '/categories', undefined, t)).body
  for (const amount of [0, -1, '5', null]) {
    assert.equal((await call('POST', '/expenses', { description: 'x', amount, categoryId: cats[0].id }, t)).status, 400)
  }
  const body = { id: crypto.randomUUID(), description: 'Petrol', amount: 500.456, categoryId: cats[0].id, paymentMethod: 'UPI' }
  assert.equal((await call('POST', '/expenses', body, t)).body.amount, 500.46)
  assert.equal((await call('POST', '/expenses', body, t)).status, 200)
  assert.equal((await call('GET', '/expenses', undefined, t)).body.length, 1)
  const edited = await call('PUT', `/expenses/${body.id}`, { categoryId: cats[1].id, paymentMethod: null }, t)
  assert.equal(edited.body.categoryId, cats[1].id)
  assert.equal(edited.body.paymentMethod, null)
  assert.equal(edited.body.description, 'Petrol')
  assert.equal((await call('DELETE', `/expenses/${body.id}`, undefined, t)).status, 200)
  assert.deepEqual((await call('GET', '/expenses', undefined, t)).body, [])
})

test('categories: order is saved, names are unique, delete moves or removes expenses', async () => {
  const t = await signup('cat@test.dev')
  const cats = (await call('GET', '/categories', undefined, t)).body
  const reversed = cats.map((c: any) => c.id).reverse()
  await call('PUT', '/categories/order', { ids: reversed }, t)
  assert.deepEqual((await call('GET', '/categories', undefined, t)).body.map((c: any) => c.id), reversed)
  assert.equal((await call('POST', '/categories', { name: 'transport' }, t)).status, 409)

  const [x, y] = cats
  await call('POST', '/expenses', { description: 'one', amount: 1, categoryId: x.id }, t)
  assert.equal((await call('DELETE', `/categories/${x.id}?moveTo=${y.id}`, undefined, t)).status, 200)
  assert.equal((await call('GET', '/expenses', undefined, t)).body[0].categoryId, y.id)
  assert.equal((await call('DELETE', `/categories/${y.id}`, undefined, t)).status, 200)
  assert.deepEqual((await call('GET', '/expenses', undefined, t)).body, [])
})

test('google: new account, unverified email, and linking removes an unproven password', async () => {
  const google = (p: object) => call('POST', '/auth/google', { credential: JSON.stringify(p) })
  assert.equal((await google({ sub: 'g1', email: 'new@test.dev', email_verified: true, name: 'New' })).status, 201)
  assert.equal((await google({ sub: 'g1', email: 'new@test.dev', email_verified: true })).status, 200)
  assert.equal((await google({ sub: 'g2', email: 'x@test.dev', email_verified: false })).status, 401)

  const squatter = await signup('victim@test.dev')
  const linked = await google({ sub: 'g3', email: 'victim@test.dev', email_verified: true })
  assert.equal(linked.body.passwordRemoved, true)
  assert.equal((await call('GET', '/expenses', undefined, squatter)).status, 401)
  assert.equal((await call('POST', '/auth/login', { email: 'victim@test.dev', password: 'correct horse' })).status, 401)
})

test('changing the password signs out old sessions; deleting the account removes its data', async () => {
  const old = await signup('pw@test.dev')
  assert.equal((await call('PUT', '/auth/password', { currentPassword: 'bad', newPassword: 'another horse' }, old)).status, 400)
  const { token } = (await call('PUT', '/auth/password', { currentPassword: 'correct horse', newPassword: 'another horse' }, old)).body
  assert.equal((await call('GET', '/auth/me', undefined, old)).status, 401)
  assert.equal((await call('DELETE', '/auth/me', { email: 'other@test.dev' }, token)).status, 400)
  assert.equal((await call('DELETE', '/auth/me', { email: 'pw@test.dev' }, token)).status, 200)
  assert.equal(await prisma.category.count({ where: { user: { email: 'pw@test.dev' } } }), 0)
  assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401)
})

test('goals: private, checked, and money is never counted twice', async () => {
  const [mine, other] = [await signup('goals@test.dev'), await signup('goals2@test.dev')]
  const made = await call('POST', '/goals', { name: ' Goa ', target: 40000, saved: 0, dueDate: '2027-06-01' }, mine)
  assert.equal(made.status, 201)
  assert.deepEqual([made.body.name, made.body.saved, made.body.dueDate], ['Goa', 0, '2027-06-01'])
  const path = `/goals/${made.body.id}`
  for (const bad of [{ name: '', target: 1 }, { name: 'x', target: 0 }, { name: 'x', target: 1, saved: -1 }, { name: 'x', target: 1, dueDate: '2027-02-30' }]) {
    assert.equal((await call('POST', '/goals', bad, mine)).status, 400)
  }
  assert.equal((await call('POST', `${path}/money`, { amount: 500.25, from: 0 }, mine)).body.saved, 500.25)
  assert.equal((await call('POST', `${path}/money`, { amount: 500.25, from: 0 }, mine)).status, 409)
  assert.equal((await call('POST', `${path}/money`, { amount: -600, from: 500.25 }, mine)).status, 400)
  assert.equal((await call('POST', `${path}/money`, { amount: 'x', from: 500.25 }, mine)).status, 400)
  assert.equal((await call('POST', `${path}/money`, { amount: -500.25, from: 500.25 }, mine)).body.saved, 0)
  assert.equal((await call('PUT', path, { dueDate: null, target: 50000 }, mine)).body.dueDate, null)
  assert.equal((await call('GET', '/goals')).status, 401)
  assert.equal((await call('GET', '/goals', undefined, other)).body.length, 0)
  for (const [method, p, body] of [['PUT', path, { name: 'x' }], ['POST', `${path}/money`, { amount: 1, from: 0 }], ['DELETE', path, undefined]] as const) {
    assert.equal((await call(method, p, body, other)).status, 404)
  }
  assert.equal((await call('DELETE', path, undefined, mine)).status, 200)
  assert.equal((await call('GET', '/goals', undefined, mine)).body.length, 0)
})

test('the last reviewed month is remembered', async () => {
  const token = await signup('review@test.dev')
  assert.equal((await call('GET', '/auth/me', undefined, token)).body.reviewedMonth, null)
  assert.equal((await call('PUT', '/auth/me', { reviewedMonth: '2026-13' }, token)).status, 400)
  assert.equal((await call('PUT', '/auth/me', { reviewedMonth: '2026-12' }, token)).body.reviewedMonth, '2026-12')
})
