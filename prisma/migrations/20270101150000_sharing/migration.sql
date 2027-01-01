-- Expenses, categories, goals and the monthly budget now belong to a household, so people can share them.
-- No data is dropped. These columns are no longer used and can be dropped in a later migration:
--   "User"."monthlyBudget", "User"."reviewedMonth", "Category"."userId", "Goal"."userId"

CREATE TABLE "Household" (
    "id" TEXT NOT NULL,
    "monthlyBudget" DOUBLE PRECISION,
    "reviewedMonth" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Household_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Invite" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "householdId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,

    CONSTRAINT "Invite_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "User" ADD COLUMN "householdId" TEXT, ADD COLUMN "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Category" ADD COLUMN "householdId" TEXT;
ALTER TABLE "Expense" ADD COLUMN "householdId" TEXT;
ALTER TABLE "Goal" ADD COLUMN "householdId" TEXT;

-- Every existing account gets a household of its own. Reusing the account's id keeps this simple; the two never have to match.
INSERT INTO "Household" ("id", "monthlyBudget", "reviewedMonth", "createdAt")
SELECT "id", "monthlyBudget", "reviewedMonth", "createdAt" FROM "User";
UPDATE "User" SET "householdId" = "id", "joinedAt" = "createdAt";
UPDATE "Category" SET "householdId" = "userId" WHERE "userId" IS NOT NULL;
UPDATE "Expense" SET "householdId" = "userId" WHERE "userId" IS NOT NULL;
UPDATE "Goal" SET "householdId" = "userId";

ALTER TABLE "User" ALTER COLUMN "householdId" SET NOT NULL;
ALTER TABLE "Goal" ALTER COLUMN "householdId" SET NOT NULL;

-- Deleting one account must not delete what others share
ALTER TABLE "Category" DROP CONSTRAINT "Category_userId_fkey";
ALTER TABLE "Goal" DROP CONSTRAINT "Goal_userId_fkey";
ALTER TABLE "Goal" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "Expense" DROP CONSTRAINT "Expense_userId_fkey";
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

DROP INDEX "Category_userId_idx";
DROP INDEX "Goal_userId_idx";
DROP INDEX "Expense_userId_date_idx";
CREATE UNIQUE INDEX "Invite_tokenHash_key" ON "Invite"("tokenHash");
CREATE INDEX "Invite_householdId_idx" ON "Invite"("householdId");
CREATE INDEX "User_householdId_idx" ON "User"("householdId");
CREATE INDEX "Category_householdId_idx" ON "Category"("householdId");
CREATE INDEX "Expense_householdId_date_idx" ON "Expense"("householdId", "date");
CREATE INDEX "Expense_userId_idx" ON "Expense"("userId");
CREATE INDEX "Goal_householdId_idx" ON "Goal"("householdId");

ALTER TABLE "Invite" ADD CONSTRAINT "Invite_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Invite" ADD CONSTRAINT "Invite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "User" ADD CONSTRAINT "User_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Category" ADD CONSTRAINT "Category_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Goal" ADD CONSTRAINT "Goal_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;
