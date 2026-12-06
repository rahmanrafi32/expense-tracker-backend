-- A recurring payment can be a transfer to another of the user's wallets (money set aside in a
-- savings book) instead of an expense. Every existing recurring payment stays an expense.
CREATE TYPE "RecurringKind" AS ENUM ('EXPENSE', 'TRANSFER');

ALTER TABLE "ReccuringExpenses" ADD COLUMN "kind" "RecurringKind" NOT NULL DEFAULT 'EXPENSE',
ADD COLUMN "transferToWalletId" TEXT;

CREATE INDEX "ReccuringExpenses_transferToWalletId_idx" ON "ReccuringExpenses"("transferToWalletId");

-- Deleting the target wallet (or its book) keeps the recurring transfer; it asks for a new target.
ALTER TABLE "ReccuringExpenses" ADD CONSTRAINT "ReccuringExpenses_transferToWalletId_fkey" FOREIGN KEY ("transferToWalletId") REFERENCES "BookWallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
