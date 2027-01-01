-- Only adds: nothing existing is changed, and the version before this keeps working.
ALTER TABLE "Goal" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'save';

ALTER TABLE "Expense" ADD COLUMN "goalId" TEXT;
CREATE INDEX "Expense_goalId_idx" ON "Expense"("goalId");
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "Goal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "GoalMove" (
    "id" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "goalId" TEXT NOT NULL,
    "userId" TEXT,
    CONSTRAINT "GoalMove_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "GoalMove_goalId_idx" ON "GoalMove"("goalId");
CREATE INDEX "GoalMove_userId_idx" ON "GoalMove"("userId");
ALTER TABLE "GoalMove" ADD CONSTRAINT "GoalMove_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "Goal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GoalMove" ADD CONSTRAINT "GoalMove_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
