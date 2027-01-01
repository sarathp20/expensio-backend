/**
 * Gives every expense and category from before accounts existed to one account.
 *   npx tsx scripts/claim.ts you@example.com          shows what would happen
 *   npx tsx scripts/claim.ts you@example.com --apply  does it
 * Who added them was never recorded, so that stays empty.
 * Sign up in the app first. Run it on the server, by hand: it is not reachable from the web.
 */
import 'dotenv/config'
import { moveCategories } from '../src/lib/household'
import { prisma } from '../src/lib/prisma'
import { STARTER_CATEGORIES } from '../src/lib/starter'

const main = async () => {
  const email = process.argv[2]?.toLowerCase()
  const apply = process.argv.includes('--apply')
  if (!email) throw new Error('Usage: npx tsx scripts/claim.ts you@example.com [--apply]')
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) throw new Error(`No account for ${email}. Sign up in the app first.`)

  const { householdId } = user
  const categories = await prisma.category.count({ where: { householdId: null } })
  const expenses = await prisma.expense.count({ where: { householdId: null } })
  console.log(`${expenses} expenses and ${categories} categories have no owner.`)
  if (!apply) return console.log(`Nothing changed. Add --apply to give them to ${email}.`)
  if (categories === 0 && expenses === 0) return

  await prisma.$transaction(async tx => {
    // Starter categories nobody used would only duplicate the real ones.
    await tx.category.deleteMany({
      where: { householdId, budget: null, name: { in: STARTER_CATEGORIES.map(c => c.name) }, expenses: { none: {} } },
    })
    await moveCategories(tx, null, householdId)
    await tx.expense.updateMany({ where: { householdId: null }, data: { householdId } })
  }, { timeout: 20_000 })
  console.log(`Done. They now belong to ${email}.`)
}

main().catch(e => { console.error(e.message); process.exitCode = 1 }).finally(() => prisma.$disconnect())
