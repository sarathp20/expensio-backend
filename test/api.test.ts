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
  await prisma.household.deleteMany()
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
  const household = (await prisma.user.findUniqueOrThrow({ where: { email: 'pw@test.dev' } })).householdId
  assert.equal((await call('DELETE', '/auth/me', { email: 'pw@test.dev' }, token)).status, 200)
  assert.equal(await prisma.household.count({ where: { id: household } }), 0)
  assert.equal(await prisma.category.count({ where: { householdId: household } }), 0)
  assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401)
})

test('money from goals and debts: linked, limited and never counted twice', async () => {
  const [me, other] = [await signup('od@test.dev'), await signup('od2@test.dev')]
  const cat = (await call('GET', '/categories', undefined, me)).body[0].id
  const spend = (body: object, token = me) => call('POST', '/expenses', { description: 'Medicine', amount: 5000, categoryId: cat, ...body }, token)
  const od = (await call('POST', '/goals', { kind: 'debt', name: 'Overdraft', target: 100000, saved: 7 }, me)).body
  assert.deepEqual([od.kind, od.saved, od.moves], ['debt', 0, []])
  assert.equal((await call('POST', '/goals', { kind: 'x', name: 'a', target: 1 }, me)).status, 400)
  const money = (id: string, amount: number, from: number) => call('POST', `/goals/${id}/money`, { amount, from }, me)
  const paid = await money(od.id, 30000, 0)
  assert.deepEqual([paid.body.saved, paid.body.moves.length, paid.body.moves[0].amount], [30000, 1, 30000])

  // the expense carries the link, the goal itself isn't touched
  const bill = (await spend({ goalId: od.id })).body
  assert.equal(bill.goalId, od.id)
  assert.equal((await call('GET', '/goals', undefined, me)).body[0].saved, 30000)
  // owed: 100000 - 30000 + 5000
  assert.match((await money(od.id, 75001, 30000)).body.error, /only owe ₹75,000/)
  assert.equal((await money(od.id, 75000, 30000)).status, 200)
  assert.equal((await money(od.id, -200000, 105000)).body.saved, -95000) // a debt may grow past its start
  assert.equal((await money(od.id, 1, -95000)).body.saved, -94999)

  // savings can't pay for more than they hold, counting what other expenses took
  const fund = (await call('POST', '/goals', { name: 'Fund', target: 9000, saved: 6000 }, me)).body
  const id = '11111111-1111-4111-8111-111111111111'
  assert.equal((await spend({ id, goalId: fund.id })).status, 201)
  assert.equal((await spend({ id, goalId: fund.id })).status, 200) // sent again after a lost reply
  assert.match((await spend({ goalId: fund.id, amount: 1000.5 })).body.error, /only ₹1,000 in Fund/)
  assert.equal((await money(fund.id, -1001, 6000)).status, 400)
  assert.equal((await call('PUT', `/expenses/${id}`, { amount: 6001 }, me)).status, 400)
  assert.equal((await call('PUT', `/expenses/${id}`, { amount: 6000 }, me)).status, 200)
  assert.equal((await call('PUT', `/expenses/${bill.id}`, { goalId: fund.id }, me)).status, 400)
  assert.equal((await call('PUT', `/expenses/${id}`, { goalId: null }, me)).body.goalId, null)
  assert.equal((await call('PUT', `/expenses/${id}`, { goalId: od.id }, me)).body.goalId, od.id)

  const theirs = (await call('GET', '/categories', undefined, other)).body[0].id
  assert.equal((await spend({ categoryId: theirs, goalId: od.id }, other)).status, 400)
  assert.equal((await call('DELETE', `/goals/${od.id}`, undefined, me)).status, 200)
  const left = (await call('GET', '/expenses', undefined, me)).body
  assert.deepEqual(left.map((e: any) => e.goalId), [null, null])
  assert.equal((await spend({ goalId: od.id })).status, 400)
})

test('money put into a goal can be dated and taken back', async () => {
  const [me, other] = [await signup('moves@test.dev'), await signup('moves2@test.dev')]
  const cat = (await call('GET', '/categories', undefined, me)).body[0].id
  const goal = (body: object) => call('POST', '/goals', { name: 'G', target: 1000, ...body }, me).then(r => r.body.id)
  const money = (id: string, amount: number, from: number, date?: string) => call('POST', `/goals/${id}/money`, { amount, from, date }, me)
  const undo = (id: string, move: string, token = me) => call('DELETE', `/goals/${id}/money/${move}`, undefined, token)
  const od = await goal({ kind: 'debt' })
  await money(od, 300.1, 0)
  const two = (await money(od, 200.2, 300.1, '2026-12-20T06:00:00.000Z')).body
  assert.deepEqual(two.moves.map((m: any) => m.amount), [300.1, 200.2]) // by the day it happened, not when it was entered
  assert.equal((await money(od, 1, 500.3, 'x')).status, 400)
  assert.equal((await undo(od, two.moves[0].id, other)).status, 404)
  const one = await undo(od, two.moves[0].id)
  assert.deepEqual([one.body.saved, one.body.moves.length], [200.2, 1])
  assert.equal((await undo(od, two.moves[0].id)).status, 404)
  // a loan can't go if that leaves more paid back than was owed
  const loan = (await money(od, -500, 200.2)).body.moves.find((m: any) => m.amount < 0).id
  await money(od, 1299.8, -299.8)
  assert.equal((await undo(od, loan)).status, 400)
  // nor savings that an expense already used
  const fund = await goal({})
  const put = (await money(fund, 100, 0)).body.moves[0].id
  await call('POST', '/expenses', { description: 'x', amount: 60, categoryId: cat, goalId: fund }, me)
  assert.equal((await undo(fund, put)).status, 400)
  const goals = (await call('GET', '/goals', undefined, me)).body
  assert.deepEqual(goals.map((g: any) => [g.saved, g.moves.length]), [[1000, 3], [100, 1]]) // refused means unchanged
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

// ── Sharing ───────────────────────────────────────────────────────────────

const get = async (path: string, token: string) => (await call('GET', path, undefined, token)).body
const invite = async (token: string) => (await call('POST', '/household/invite', undefined, token)).body.token as string
const join = (link: string, token: string) => call('POST', '/household/join', { token: link }, token)
const add = async (token: string, description: string, over: object = {}) =>
  (await call('POST', '/expenses', { description, amount: 10, categoryId: (await get('/categories', token))[0].id, ...over }, token)).body
const pair = async (name: string) => {
  const [a, b] = [await signup(`${name}1@test.dev`), await signup(`${name}2@test.dev`)]
  assert.equal((await join(await invite(a), b)).status, 200)
  return [a, b] as const
}

test('sharing: joining brings everything together, and both can change it', async () => {
  const [a, b] = [await signup('join1@test.dev'), await signup('join2@test.dev')]
  await call('PUT', '/auth/me', { monthlyBudget: 30000, reviewedMonth: '2026-12' }, a)
  await call('PUT', '/auth/me', { monthlyBudget: 999 }, b)
  const catsA = await get('/categories', a), catsB = await get('/categories', b)
  await call('PUT', `/categories/${catsA[1].id}`, { budget: 5000 }, a)
  await call('PUT', `/categories/${catsB[1].id}`, { name: 'GROCERIES', budget: 1 }, b)
  const own = (await call('POST', '/categories', { name: 'Yoga' }, b)).body
  const mine = await add(a, 'Milk', { categoryId: catsA[1].id })
  const hers = await add(b, 'Rice', { categoryId: catsB[1].id })
  await add(b, 'Class', { categoryId: own.id })
  await call('POST', '/goals', { name: 'Goa', target: 100 }, b)

  const link = await invite(a)
  const look = await call('POST', '/household/invite/look', { token: link })
  assert.deepEqual([look.status, look.body.name], [200, 'Test'])
  const joined = await join(link, b)
  assert.equal(joined.status, 200)
  assert.equal(joined.body.members.length, 2)
  assert.equal(joined.body.monthlyBudget, 30000)
  assert.equal(joined.body.reviewedMonth, '2026-12')

  for (const path of ['/expenses', '/categories', '/goals']) assert.deepEqual(await get(path, a), await get(path, b))
  const cats = await get('/categories', a), list = await get('/expenses', a)
  assert.deepEqual(cats.map((c: any) => c.name), [...catsA.map((c: any) => c.name), 'Yoga'])
  assert.equal(cats[1].budget, 5000)
  assert.equal(list.length, 3)
  const rice = list.find((e: any) => e.id === hers.id)
  assert.equal(rice.categoryId, catsA[1].id)
  const [meA, meB] = [await get('/auth/me', a), await get('/auth/me', b)]
  assert.equal(rice.userId, meB.id)
  assert.equal(mine.userId, meA.id)

  // either can edit, delete and set budgets; who added it stays
  const edited = await call('PUT', `/expenses/${mine.id}`, { amount: 99 }, b)
  assert.deepEqual([edited.body.amount, edited.body.userId], [99, meA.id])
  assert.equal((await call('DELETE', `/expenses/${hers.id}`, undefined, a)).status, 200)
  await call('PUT', '/auth/me', { monthlyBudget: 100 }, b)
  assert.equal((await get('/auth/me', a)).monthlyBudget, 100)
  // but name and layout are their own
  await call('PUT', '/auth/me', { name: 'Anu', homeLayout: [{ id: 'recent', visible: false }] }, b)
  assert.deepEqual([(await get('/auth/me', a)).name, (await get('/auth/me', a)).homeLayout], ['Test', null])
  // an undone delete keeps who added it, and nobody outside can be named
  const outsider = await get('/auth/me', await signup('join3@test.dev'))
  assert.equal((await add(a, 'Rice', { userId: meB.id })).userId, meB.id)
  assert.equal((await add(a, 'Old', { userId: null })).userId, null)
  assert.equal((await add(a, 'Odd', { userId: outsider.id })).userId, null)
})

test('sharing: a link works once, expires, and can be cancelled', async () => {
  const [a, b, c] = [await signup('link1@test.dev'), await signup('link2@test.dev'), await signup('link3@test.dev')]
  const used = await invite(a)
  assert.equal((await join(used, a)).status, 409)
  assert.equal((await join(used, b)).status, 200)
  assert.equal((await join(used, c)).status, 404)
  assert.equal((await call('POST', '/household/invite/look', { token: used })).status, 404)
  for (const bad of [undefined, '', 'nope', { a: 1 }]) assert.equal((await call('POST', '/household/join', { token: bad }, c)).status, 404)

  const cancelled = await invite(b)
  assert.equal((await get('/auth/me', a)).openInvites, 1)
  await call('DELETE', '/household/invite', undefined, a)
  assert.equal((await join(cancelled, c)).status, 404)

  const old = await invite(a)
  await prisma.invite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } })
  assert.equal((await join(old, c)).status, 404)
  assert.equal((await get('/auth/me', a)).openInvites, 0)
  for (let i = 0; i < 5; i++) await invite(a)
  assert.equal((await call('POST', '/household/invite', undefined, a)).status, 429)
  for (const [method, path] of [['POST', '/household/invite'], ['DELETE', '/household/invite'], ['POST', '/household/join'], ['DELETE', '/household/members/x']] as const) {
    assert.equal((await call(method, path)).status, 401)
  }
  assert.ok(!(await prisma.invite.findMany()).some(i => JSON.stringify(i).includes(old)))
})

test('sharing: two people opening the same link at once, only one gets in', async () => {
  const a = await signup('race0@test.dev')
  const others = [await signup('race1@test.dev'), await signup('race2@test.dev')]
  const link = await invite(a)
  const results = await Promise.all(others.map(t => join(link, t)))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 404])
  assert.equal((await get('/auth/me', a)).members.length, 2)
})

test('sharing: someone who already shares must stop first, and loses nothing by trying', async () => {
  const [a, b] = await pair('busy')
  await add(b, 'Kept')
  const link = await invite(await signup('busy3@test.dev'))
  assert.equal((await join(link, b)).status, 409)
  assert.equal((await get('/expenses', a)).length, 1)
  assert.equal((await call('POST', '/household/invite/look', { token: link })).status, 200) // still unused
})

test('sharing: leaving, removing and deleting keep what is shared', async () => {
  const [a, b] = await pair('leave')
  await add(a, 'From a'); await add(b, 'From b')
  const [idA, idB] = [(await get('/auth/me', a)).id, (await get('/auth/me', b)).id]
  const waiting = await invite(b)
  assert.equal((await call('DELETE', `/household/members/${idA}`, undefined, b)).status, 403) // a was there first
  assert.equal((await call('DELETE', `/household/members/${idB}`, undefined, a)).status, 200)
  assert.equal((await join(waiting, b)).status, 404) // an old link is no way back in
  assert.deepEqual(await get('/expenses', b), [])
  assert.equal((await get('/categories', b)).length, 7)
  assert.equal((await get('/expenses', a)).length, 2)
  assert.equal((await call('DELETE', `/household/members/${idA}`, undefined, a)).status, 409) // alone again
  assert.equal((await call('DELETE', `/household/members/${idB}`, undefined, a)).status, 404)

  // the first one leaves: the other keeps everything
  const [c, d] = await pair('first')
  await add(c, 'From c')
  assert.equal((await call('DELETE', `/household/members/${(await get('/auth/me', c)).id}`, undefined, c)).body.members.length, 1)
  assert.deepEqual([(await get('/expenses', c)).length, (await get('/expenses', d)).length], [0, 1])

  // deleting an account leaves the shared expenses, without a name
  const [e, f] = await pair('gone')
  await add(e, 'From e')
  assert.equal((await call('DELETE', '/auth/me', { email: 'gone1@test.dev' }, e)).status, 200)
  const left = await get('/expenses', f)
  assert.deepEqual(left.map((x: any) => [x.description, x.userId]), [['From e', null]])
  assert.ok((await get('/categories', f)).length > 0)
})

test('sharing: links made before Google proved the email stop working', async () => {
  const squatter = await signup('owner@test.dev')
  const link = await invite(squatter)
  await call('POST', '/auth/google', { credential: JSON.stringify({ sub: 'g9', email: 'owner@test.dev', email_verified: true }) })
  assert.equal((await join(link, await signup('late@test.dev'))).status, 404)
})
