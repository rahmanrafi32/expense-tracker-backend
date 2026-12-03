-- Wallets get their own name, and rows, transfers, emergency entries and recurring bills
-- name their wallet. The rows themselves are filled in by the next migration.

-- AlterTable
ALTER TABLE "EmergencyFund" ADD COLUMN     "walletId" TEXT;

-- AlterTable
ALTER TABLE "ReccuringExpenses" ADD COLUMN     "walletId" TEXT;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "walletId" TEXT;

-- AlterTable
ALTER TABLE "Transfer" ADD COLUMN     "fromWalletId" TEXT,
ADD COLUMN     "toWalletId" TEXT;

-- AlterTable
ALTER TABLE "BookWallet" ADD COLUMN     "name" TEXT;

-- A wallet is named after the payment method it was added as.
UPDATE "BookWallet" w
SET "name" = pm."name"
FROM "PaymentMethod" pm
WHERE pm."id" = w."paymentMethodId";

ALTER TABLE "BookWallet" ALTER COLUMN "name" SET NOT NULL;

-- CreateIndex
CREATE INDEX "Transaction_walletId_idx" ON "Transaction"("walletId");

-- AddForeignKey
ALTER TABLE "EmergencyFund" ADD CONSTRAINT "EmergencyFund_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "BookWallet"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReccuringExpenses" ADD CONSTRAINT "ReccuringExpenses_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "BookWallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "BookWallet"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_fromWalletId_fkey" FOREIGN KEY ("fromWalletId") REFERENCES "BookWallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_toWalletId_fkey" FOREIGN KEY ("toWalletId") REFERENCES "BookWallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
