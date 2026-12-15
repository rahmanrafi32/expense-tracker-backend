-- CreateEnum
CREATE TYPE "PremiumStatus" AS ENUM ('ACTIVE', 'MATURED', 'SURRENDERED');

-- CreateEnum
CREATE TYPE "PremiumPaymentSource" AS ENUM ('RECORDED', 'IMPORTED');

-- AlterTable
ALTER TABLE "ReccuringExpenses" ADD COLUMN     "endedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "premiumPayoutId" TEXT;

-- CreateTable
CREATE TABLE "Premium" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "provider" VARCHAR(200),
    "policyNumber" VARCHAR(100),
    "amount" DECIMAL(14,2) NOT NULL,
    "frequency" "ExpenseFrequency" NOT NULL,
    "firstDueDate" DATE NOT NULL,
    "totalPremiums" INTEGER NOT NULL,
    "maturityDate" DATE,
    "maturityAmount" DECIMAL(14,2),
    "sumAssured" DECIMAL(14,2),
    "openingPaidCount" INTEGER NOT NULL DEFAULT 0,
    "openingPaidAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "categoryId" TEXT,
    "recurringExpenseId" TEXT,
    "status" "PremiumStatus" NOT NULL DEFAULT 'ACTIVE',
    "closedDate" DATE,
    "payoutAmount" DECIMAL(14,2),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Premium_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PremiumPayment" (
    "id" TEXT NOT NULL,
    "premiumId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "source" "PremiumPaymentSource" NOT NULL,
    "transactionId" TEXT NOT NULL,
    "previousDueDate" TIMESTAMP(3),
    "previousCycleStartedAt" TIMESTAMP(3),
    "fundReleased" DECIMAL(14,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PremiumPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Premium_recurringExpenseId_key" ON "Premium"("recurringExpenseId");

-- CreateIndex
CREATE INDEX "Premium_bookId_status_idx" ON "Premium"("bookId", "status");

-- CreateIndex
CREATE INDEX "Premium_categoryId_idx" ON "Premium"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "PremiumPayment_transactionId_key" ON "PremiumPayment"("transactionId");

-- CreateIndex
CREATE INDEX "PremiumPayment_premiumId_date_idx" ON "PremiumPayment"("premiumId", "date");

-- CreateIndex
CREATE INDEX "Transaction_premiumPayoutId_idx" ON "Transaction"("premiumPayoutId");

-- AddForeignKey
ALTER TABLE "Premium" ADD CONSTRAINT "Premium_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Premium" ADD CONSTRAINT "Premium_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Premium" ADD CONSTRAINT "Premium_recurringExpenseId_fkey" FOREIGN KEY ("recurringExpenseId") REFERENCES "ReccuringExpenses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_premiumId_fkey" FOREIGN KEY ("premiumId") REFERENCES "Premium"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_premiumPayoutId_fkey" FOREIGN KEY ("premiumPayoutId") REFERENCES "Premium"("id") ON DELETE CASCADE ON UPDATE CASCADE;
