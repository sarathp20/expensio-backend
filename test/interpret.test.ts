import test from 'node:test'
import assert from 'node:assert/strict'
import { buildHistory, fromHistory, interpret, relevantHistory } from '../src/lib/interpret'

const cats = [{ id: 'a', name: 'Transport', icon: null }, { id: 'b', name: 'Groceries', icon: null }]
const today = '2027-01-15'
const base = { item: 'Petrol', amount: 500, date: today, categoryId: 'a', alternativeIds: [], newCategories: [], paymentMethod: null }
const one = (over: object, history = new Map<string, string>()) => interpret([{ ...base, ...over }], cats, history, today)[0]!

test('drops a category id the model made up', () => {
  assert.equal(one({ categoryId: 'nope' }).categoryId, null)
})
test('a past choice beats the model, and the model choice becomes an alternative', () => {
  const r = one({}, buildHistory([{ description: ' petrol ', categoryId: 'b' }, { description: 'Petrol', categoryId: 'a' }]))
  assert.equal(r.categoryId, 'b')
  assert.equal(r.matchedBy, 'history')
  assert.deepEqual(r.alternatives, ['a'])
})
test('suggesting a name that exists points to the existing category', () => {
  const r = one({ newCategories: [{ name: 'groceries', icon: '🛒' }, { name: 'Fuel', icon: '⛽' }, { name: 'fuel', icon: '⛽' }] })
  assert.deepEqual(r.alternatives, ['b'])
  assert.deepEqual(r.newCategories, [{ name: 'Fuel', icon: '⛽' }])
})
test('bad amounts and dates are made safe', () => {
  assert.equal(one({ amount: null }).amount, null)
  assert.equal(one({ amount: -5 }).amount, null)
  assert.equal(one({ date: '2027-01-14' }).date, '2027-01-14')
  assert.equal(one({ date: '2027-02-31' }).date, today)
  assert.equal(one({ date: '2028-01-01' }).date, today)
})
test('output that is not a list gives no expenses', () => {
  assert.deepEqual(interpret({ oops: 1 }, cats, new Map(), today), [])
})

const history = new Map([['tea', 'b'], ['petrol', 'a'], ['dog food', 'gone'], ['milk and bread', 'b']])
const labels = new Map([['tea', 'Tea'], ['petrol', 'Petrol']])
const quick = (m: string) => fromHistory(m, history, labels, cats, today)?.map(i => [i.item, i.amount, i.categoryId]) ?? null

test('items filed before need no AI', () => {
  assert.deepEqual(quick('tea 20'), [['Tea', 20, 'b']])
  assert.deepEqual(quick('Tea ₹20, petrol 1,500rs'), [['Tea', 20, 'b'], ['Petrol', 1500, 'a']])
  assert.deepEqual(quick('tea 20.50 and petrol 500'), [['Tea', 20.5, 'b'], ['Petrol', 500, 'a']])
})
test('anything more than that goes to the AI', () => {
  for (const m of ['tea 20 yesterday', 'tea', 'green tea 20', 'tea 20, cake 50', 'tea 1.5k', '3 tea 20', 'dog food 800', 'tea 0', 'tea 20 30']) {
    assert.equal(quick(m), null, m)
  }
})
test('similar past choices come first', () => {
  const h = new Map([['rent', 'a'], ['bus', 'a'], ['coconut oil', 'b']])
  assert.deepEqual(relevantHistory('coconut 40', h, 2).map(e => e.item), ['coconut oil', 'rent'])
})

test('the goal the money came from must be one they have', () => {
  const goals = [{ id: 'od', name: 'Overdraft', kind: 'debt' }]
  const read = (goalId: unknown) => interpret([{ ...base, goalId }], cats, new Map(), today, goals)[0]!.goalId
  assert.deepEqual([read('od'), read('nope'), read(undefined)], ['od', null, null])
})
