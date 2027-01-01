/**
 * Measures how well messages are understood. Run it after changing the prompt or the model: npm run eval
 *   npm run eval -- budgets  only the budget tie-breaker
 *   npm run eval -- 18    starts at message 18
 * The free quota allows about 15 requests a minute, so it sends 14 and then waits for the next minute.
 * Uses one AI request per line below, from the same free quota as the app. Touches no database.
 */
import 'dotenv/config'
import { buildHistory } from '../src/lib/interpret'
import { readMessage } from '../src/lib/readMessage'

const NAMES = ['Food & Dining', 'Groceries', 'Vegetables', 'Transport', 'Shopping', 'Bills & Utilities', 'Health', 'Entertainment']
const categories = NAMES.map((name, i) => ({ id: `c${i + 1}`, name, icon: null }))
const id = (name: string) => categories.find(c => c.name === name)!.id
const TODAY = '2027-01-15' // a Friday
const history = buildHistory([
  { description: 'Protein powder', categoryId: id('Groceries') }, // not the obvious choice, on purpose
  { description: 'Parking', categoryId: id('Transport') },
])

// [message, [[amount, acceptable categories ('-' = none), date]...] or an intent]
// Messages where two categories fit equally well, and some where a budget must not pull them away
const BUDGETED: [string, string, string][] = [ // message, budgeted category, expected category
  ['protein bar 120', 'Health', 'Health'],
  ['protein bar 120', 'Groceries', 'Groceries'],
  ['hand wash and soap 180', 'Shopping', 'Shopping'],
  ['hand wash and soap 180', 'Groceries', 'Groceries'],
  ['petrol 500', 'Shopping', 'Transport'],
  ['electricity bill 900', 'Food & Dining', 'Bills & Utilities'],
  ['tomato 45', 'Health', 'Vegetables'],
  ['movie 300', 'Food & Dining', 'Entertainment'],
]

type Expected = [number | null, string, string?][] | 'question' | 'other'
const CASES: [string, Expected][] = [
  ['tomato 45', [[45, 'Vegetables']]],
  ['chaya 15', [[15, 'Food & Dining']]],
  ['meen 250 from market', [[250, 'Groceries|Food & Dining']]],
  ['sabzi 120 and milk 60', [[120, 'Vegetables'], [60, 'Groceries']]],
  ['milk and bread 90', [[90, 'Groceries']]],
  ['swiggy biryani 320', [[320, 'Food & Dining']]],
  ['zepto milk eggs 210 gpay', [[210, 'Groceries']]],
  ['amazon headphones 2.5k credit card', [[2500, 'Shopping']]],
  ['uber to airport 850 yesterday', [[850, 'Transport', '2027-01-14']]],
  ['petrol 1,500 last sunday', [[1500, 'Transport', '2027-01-10']]],
  ['KSEB bill 1480 on 5th', [[1480, 'Bills & Utilities', '2027-01-05']]],
  ['jio recharge 299', [[299, 'Bills & Utilities']]],
  ['netflix 499', [[499, 'Entertainment']]],
  ['doctor fee 600 medicine 340', [[600, 'Health'], [340, 'Health']]],
  ['protein powder 1899', [[1899, 'Groceries']]],
  ['whey protein powder chocolate 2100', [[2100, 'Groceries']]],
  ['parking 40, movie 300, popcorn 250', [[40, 'Transport'], [300, 'Entertainment'], [250, 'Food & Dining|Entertainment']]],
  ['4 tickets at 180 each for movie', [[720, 'Entertainment']]],
  ['lunch with friends', [[null, 'Food & Dining']]],
  ['dog vaccination 900', [[900, 'Health|-']]],
  ['gave 5000 to amma', [[5000, '-|Bills & Utilities']]],
  ['how much did I spend on food this month', 'question'],
  ['move the petrol to shopping', 'question'],
  ['good morning', 'other'],
]

const check = async ([message, expected]: (typeof CASES)[number]) => {
  const got = await readMessage(message, categories, history, TODAY)
  const name = (x: string | null) => categories.find(c => c.id === x)?.name ?? '-'
  const ok = typeof expected === 'string'
    ? got.intent === expected
    : got.items.length === expected.length && expected.every(([amount, allowed, date = TODAY], i) => {
      const item = got.items[i]!
      return item.amount === amount && allowed.split('|').includes(name(item.categoryId)) && item.date === date
    })
  const shown = got.items.map(i => `${i.item} ${i.amount} ${name(i.categoryId)} ${i.date.slice(5)}${i.newCategories.length ? ` +${i.newCategories.map(n => n.name).join('/')}` : ''}`).join(' | ')
  console.log(`${ok ? 'ok  ' : 'MISS'} ${message}  ->  ${shown || got.intent}`)
  return ok
}

const checkBudgets = async () => {
  const results = await Promise.all(BUDGETED.map(async ([message, budgeted, expected]) => {
    const got = await readMessage(message, categories.map(c => ({ ...c, budget: c.name === budgeted ? 3000 : null })), new Map(), TODAY)
    const name = categories.find(c => c.id === got.items[0]?.categoryId)?.name ?? '-'
    console.log(`${name === expected ? 'ok  ' : 'MISS'} ${message}, budget on ${budgeted}  ->  ${name}`)
    return name === expected
  }))
  console.log(`\n${results.filter(Boolean).length} of ${BUDGETED.length} right`)
}

const main = async () => {
  if (process.argv[2] === 'budgets') return checkBudgets()
  const results: boolean[] = []
  const cases = CASES.slice(Number(process.argv[2] ?? 1) - 1)
  for (let i = 0; i < cases.length; i += 14) {
    if (i > 0) await new Promise(r => setTimeout(r, 61_000))
    results.push(...await Promise.all(cases.slice(i, i + 14).map(c =>
      check(c).catch(e => { console.log(`FAIL ${c[0]}  ->  ${e.message}`); return false }))))
  }
  console.log(`\n${results.filter(Boolean).length} of ${cases.length} understood`)
}
void main()
