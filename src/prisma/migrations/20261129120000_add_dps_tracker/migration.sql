-- CreateEnum
CREATE TYPE "DpsStatus" AS ENUM ('ACTIVE', 'MATURED', 'ENCASHED');

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "dpsId" TEXT;

-- CreateTable
CREATE TABLE "Dps" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "bankName" VARCHAR(200) NOT NULL,
    "accountLabel" VARCHAR(100),
    "installmentAmount" DECIMAL(14,2) NOT NULL,
    "tenureMonths" INTEGER NOT NULL,
    "startDate" DATE NOT NULL,
    "interestRate" DECIMAL(5,2),
    "maturityAmount" DECIMAL(14,2),
    "status" "DpsStatus" NOT NULL DEFAULT 'ACTIVE',
    "closedDate" DATE,
    "payoutAmount" DECIMAL(14,2),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Dps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DpsInstallment" (
    "id" TEXT NOT NULL,
    "dpsId" TEXT NOT NULL,
    "installmentNo" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "fineAmount" DECIMAL(14,2),
    "date" DATE NOT NULL,
    "notes" TEXT,
    "transactionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DpsInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Dps_bookId_status_idx" ON "Dps"("bookId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DpsInstallment_transactionId_key" ON "DpsInstallment"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "DpsInstallment_dpsId_installmentNo_key" ON "DpsInstallment"("dpsId", "installmentNo");

-- CreateIndex
CREATE INDEX "Transaction_dpsId_idx" ON "Transaction"("dpsId");

-- AddForeignKey
ALTER TABLE "Dps" ADD CONSTRAINT "Dps_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DpsInstallment" ADD CONSTRAINT "DpsInstallment_dpsId_fkey" FOREIGN KEY ("dpsId") REFERENCES "Dps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DpsInstallment" ADD CONSTRAINT "DpsInstallment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_dpsId_fkey" FOREIGN KEY ("dpsId") REFERENCES "Dps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

