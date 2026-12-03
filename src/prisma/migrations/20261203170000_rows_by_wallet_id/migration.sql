-- Rows are now saved by wallet id; a payment method is only kept for apps from before wallet ids.
ALTER TABLE "EmergencyFund" ALTER COLUMN "paymentMethodId" DROP NOT NULL;
ALTER TABLE "Transfer" ALTER COLUMN "fromPaymentMethodId" DROP NOT NULL;
ALTER TABLE "Transfer" ALTER COLUMN "toPaymentMethodId" DROP NOT NULL;

-- A transfer keeps each side's wallet name when that side's book (and wallet) is deleted.
ALTER TABLE "Transfer" ADD COLUMN "deletedFromWalletName" TEXT;
ALTER TABLE "Transfer" ADD COLUMN "deletedToWalletName" TEXT;
