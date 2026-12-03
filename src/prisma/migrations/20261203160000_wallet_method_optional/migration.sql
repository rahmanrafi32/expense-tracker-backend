-- New wallets are named and have no payment method; wallets made before keep theirs.

-- AlterTable
ALTER TABLE "BookWallet" ALTER COLUMN "paymentMethodId" DROP NOT NULL;

