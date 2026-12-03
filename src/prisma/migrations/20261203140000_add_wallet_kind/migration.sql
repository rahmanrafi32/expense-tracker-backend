-- CreateEnum
CREATE TYPE "WalletKind" AS ENUM ('BANK', 'MFS', 'CASH', 'OTHER');

-- AlterTable
ALTER TABLE "BookWallet" ADD COLUMN     "kind" "WalletKind" NOT NULL DEFAULT 'OTHER';
