import test from 'node:test'
import assert from 'node:assert/strict'
import { createTools, describeCategories, describeGoal, runAgent, type AgentData } from '../src/lib/agent'

const data: AgentData = {
  today: '2027-01-15',
  categories: [{ id: 'food', name: 'Food', budget: 5000 }, { id: 'fuel', name: 'Fuel', budget: null }],
  goals: [],
  expenses: [
    { id: 'x3', description: 'Petrol', amount: 500, day: '2027-01-14', categoryId: 'fuel', paymentMethod: 'UPI', note: null },
    { id: 'x2', description: 'Lunch', amount: 250.5, day: '2027-01-10', categoryId: 'food', paymentMethod: null, note: 'office' },
    { id: 'x1', description: 'Lunch', amount: 100, day: '2026-12-10', categoryId: 'food', paymentMethod: 'Cash', note: null },
  ],
}

test('totals are exact and respect dates, category and search', () => {
  const { run } = createTools(data)
  assert.deepEqual(run('summarize_spending', { from: '2027-01-01', to: '2027-01-15' }), { total: 750.5, count: 2, average: 375.25 })
  assert.equal((run('summarize_spending', { categoryIds: ['food'] }) as any).total, 350.5)
  assert.equal((run('summarize_spending', { search: 'office' }) as any).count, 1)
  assert.deepEqual((run('summarize_spending', { groupBy: 'month' }) as any).groups.map((g: any) => g.name), ['2027-01', '2026-12'])
})
test('changes are only proposed, checked, and all or nothing', () => {
  const { run, changes } = createTools(data)
  assert.match((run('propose_changes', { changes: [{ type: 'delete_expense', ref: 'e1' }] }) as any).error, /find_expenses/)
  run('find_expenses', { search: 'petrol' })
  assert.match((run('propose_changes', { changes: [{ type: 'edit_expense', ref: 'e1', amount: 5 }, { type: 'edit_expense', ref: 'e1', categoryId: 'nope' }] }) as any).error, /Unknown category/)
  assert.equal(changes.length, 0)
  run('propose_changes', { changes: [{ type: 'edit_expense', ref: 'e1', categoryId: 'food' }, { type: 'set_category_budget', categoryId: 'fuel', amount: null }] })
  assert.deepEqual(changes, [{ type: 'edit_expense', expenseId: 'x3', patch: { categoryId: 'food' } }, { type: 'set_category_budget', categoryId: 'fuel', amount: null }])
})
test('the same change proposed twice is shown once', () => {
  const { run, changes } = createTools(data)
  const tea = { type: 'add_expense', description: 'Tea', amount: 20, categoryId: 'food' }
  run('find_expenses', { search: 'petrol' })
  run('propose_changes', { changes: [{ type: 'set_category_budget', categoryId: 'fuel', amount: 100 }, { type: 'edit_expense', ref: 'e1', amount: 5 }, tea, tea] })
  run('propose_changes', { changes: [{ type: 'set_category_budget', categoryId: 'fuel', amount: 200 }, { type: 'edit_expense', ref: 'e1', date: '2027-01-02' }, tea] })
  assert.deepEqual(changes.map(c => c.type), ['set_category_budget', 'edit_expense', 'add_expense', 'add_expense'])
  assert.deepEqual(changes[0], { type: 'set_category_budget', categoryId: 'fuel', amount: 200 })
  assert.deepEqual((changes[1] as any).patch, { amount: 5, day: '2027-01-02' })
})
test('bad tool calls come back as errors the model can read', () => {
  const { run } = createTools(data)
  for (const [name, args] of [['constructor', {}], ['find_expenses', { from: 'yesterday' }], ['summarize_spending', { categoryIds: ['zzz'] }]] as const) {
    assert.ok('error' in run(name, args))
  }
})
test('a model that never stops calling tools is cut off after four requests', async () => {
  let requests = 0
  const stubborn = (async () => {
    requests++
    return { text: undefined, functionCalls: [{ name: 'summarize_spending', args: {} }], candidates: [{ content: { role: 'model', parts: [] } }] }
  }) as never
  const result = await runAgent(data, [{ role: 'user', text: 'hi' }], stubborn)
  assert.equal(requests, 4)
  assert.ok(result.reply)
})

test('with people sharing, spending can be split by who added it', () => {
  const people = { names: ['Sarath', 'Anu'], asking: 'Anu' }
  const shared = { ...data, people, expenses: data.expenses.map((e, i) => ({ ...e, addedBy: ['Sarath', 'Anu', null][i]! })) }
  const { run } = createTools(shared)
  assert.equal((run('summarize_spending', { addedBy: 'Anu' }) as any).total, 250.5)
  assert.deepEqual((run('summarize_spending', { groupBy: 'person' }) as any).groups.map((g: any) => [g.name, g.total]), [['Sarath', 500], ['Anu', 250.5], ['Not recorded', 100]])
  assert.match((run('summarize_spending', { addedBy: 'Bob' }) as any).error, /Unknown person/)
  assert.match((createTools(data).run('summarize_spending', { addedBy: 'Anu' }) as any).error, /Unknown person/)
  assert.ok(!('groups' in createTools(data).run('summarize_spending', { groupBy: 'person' })))
})

test('the model is told what is left of each budget this month', () => {
  assert.deepEqual(describeCategories(data), [{ id: 'food', name: 'Food', monthlyBudget: 5000, spentThisMonth: 250.5, left: 4749.5 }, { id: 'fuel', name: 'Fuel' }])
  const tight = { ...data, categories: [{ id: 'food', name: 'Food', budget: 200 }] }
  assert.equal(describeCategories(tight)[0].overBudgetBy, 50.5)
})

test('goals and debts: balances follow expenses, and money moves are proposed', () => {
  const od = { id: 'od', kind: 'debt', name: 'Overdraft', target: 1000, saved: 300, dueDate: null }
  const fund = { id: 'fund', kind: 'save', name: 'Fund', target: 1000, saved: 300, dueDate: null }
  const withGoals = { ...data, goals: [od, fund], expenses: data.expenses.map(e => ({ ...e, goalId: e.id === 'x3' ? 'od' : e.id === 'x1' ? 'fund' : null })) }
  assert.equal((describeGoal(od, withGoals) as any).owedNow, 1200)
  assert.equal((describeGoal(fund, withGoals) as any).saved, 200)
  const { run, changes } = createTools(withGoals)
  assert.equal((run('summarize_spending', { goalId: 'od' }) as any).total, 500)
  assert.equal((run('find_expenses', { search: 'petrol' }) as any).expenses[0].moneyFrom, 'Overdraft')
  const bad = (c: object) => (run('propose_changes', { changes: [c] }) as any).error
  assert.match(bad({ type: 'put_into_goal', goalId: 'nope', amount: 5 }), /Unknown goal/)
  assert.match(bad({ type: 'put_into_goal', goalId: 'od', amount: -5 }), /more than 0/)
  assert.match(bad({ type: 'put_into_goal', goalId: 'od', amount: 5 }), /date is required/)
  run('propose_changes', { changes: [{ type: 'put_into_goal', goalId: 'od', amount: 50, date: '2027-01-12' }, { type: 'take_from_goal', goalId: 'fund', amount: 20, date: '2027-01-15' }, { type: 'edit_expense', ref: 'e1', goalId: null }] })
  assert.deepEqual(changes, [{ type: 'goal_money', goalId: 'od', amount: 50, day: '2027-01-12' }, { type: 'goal_money', goalId: 'fund', amount: -20, day: '2027-01-15' }, { type: 'edit_expense', expenseId: 'x3', patch: { goalId: null } }])
})
