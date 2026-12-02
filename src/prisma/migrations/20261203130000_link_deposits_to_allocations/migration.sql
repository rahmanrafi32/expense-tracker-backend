-- AlterTable
ALTER TABLE "GoalDeposit" ADD COLUMN     "reserveAllocationId" TEXT;

-- AlterTable
ALTER TABLE "SinkingFundDeposit" ADD COLUMN     "reserveAllocationId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "GoalDeposit_reserveAllocationId_key" ON "GoalDeposit"("reserveAllocationId");

-- CreateIndex
CREATE UNIQUE INDEX "SinkingFundDeposit_reserveAllocationId_key" ON "SinkingFundDeposit"("reserveAllocationId");

-- AddForeignKey
ALTER TABLE "GoalDeposit" ADD CONSTRAINT "GoalDeposit_reserveAllocationId_fkey" FOREIGN KEY ("reserveAllocationId") REFERENCES "ReserveAllocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SinkingFundDeposit" ADD CONSTRAINT "SinkingFundDeposit_reserveAllocationId_fkey" FOREIGN KEY ("reserveAllocationId") REFERENCES "ReserveAllocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

