-- Puts every existing row in the wallet it is in today, so no balance changes.
--
-- Until now a row was in a non-main wallet when it used that wallet's payment method and was
-- dated from the wallet's start; every other row was in the book's main wallet. From now on a
-- row names its wallet in "walletId", and a null "walletId" means the main wallet. So only the
-- rows of non-main wallets are set here. Every statement only fills nulls, so running this
-- again changes nothing.

-- Rows of non-main wallets (their opening rows and transfer legs included).
UPDATE "Transaction" t
SET "walletId" = w."id"
FROM "BookWallet" w
WHERE w."isMain" = false
  AND w."startsAt" IS NOT NULL
  AND t."bookId" = w."bookId"
  AND t."paymentMethodId" = w."paymentMethodId"
  AND t."date" >= w."startsAt"
  AND t."walletId" IS NULL;

-- Each side of a transfer: its leg's wallet, or the main wallet of that side's book.
UPDATE "Transfer" tr
SET "fromWalletId" = COALESCE(
  (SELECT t."walletId" FROM "Transaction" t
   WHERE t."transferId" = tr."id" AND t."type" = 'TRANSFER_OUT' LIMIT 1),
  (SELECT w."id" FROM "BookWallet" w
   WHERE w."bookId" = tr."fromBookId" AND w."isMain" = true LIMIT 1)
)
WHERE tr."fromWalletId" IS NULL AND tr."fromBookId" IS NOT NULL;

UPDATE "Transfer" tr
SET "toWalletId" = COALESCE(
  (SELECT t."walletId" FROM "Transaction" t
   WHERE t."transferId" = tr."id" AND t."type" = 'TRANSFER_IN' LIMIT 1),
  (SELECT w."id" FROM "BookWallet" w
   WHERE w."bookId" = tr."toBookId" AND w."isMain" = true LIMIT 1)
)
WHERE tr."toWalletId" IS NULL AND tr."toBookId" IS NOT NULL;

-- Emergency entries: the wallet of the entry's transaction (null stays the main wallet).
UPDATE "EmergencyFund" e
SET "walletId" = t."walletId"
FROM "Transaction" t
WHERE t."emergencyFundId" = e."id"
  AND t."walletId" IS NOT NULL
  AND e."walletId" IS NULL;

-- Recurring bills paid from a non-main wallet's method: that wallet, while it is active.
UPDATE "ReccuringExpenses" r
SET "walletId" = w."id"
FROM "BookWallet" w
WHERE w."isMain" = false
  AND w."archivedAt" IS NULL
  AND w."bookId" = r."bookId"
  AND w."paymentMethodId" = r."paymentMethodId"
  AND r."walletId" IS NULL;
