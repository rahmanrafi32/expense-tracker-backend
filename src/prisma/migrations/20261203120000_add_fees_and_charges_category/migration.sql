-- The built-in expense category for transfer fees (bank, NPSB and mobile-wallet cash-out
-- charges). Everyone sees it. It is a default category so ordinary expenses can use it too
-- (transactions accept default categories), and a system one so users can't rename or delete
-- it. Skipped when a built-in category with this name already exists, so the migration is safe
-- to run on a database that has one.
INSERT INTO "Category" ("id", "name", "isDefault", "isSystem", "isIncome", "userId", "createdAt", "updatedAt")
SELECT '14108560-0541-4c8b-86c9-e7b0bd2ddc64', 'Fees & charges', true, true, false, NULL, NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "Category" WHERE "name" = 'Fees & charges' AND "userId" IS NULL
);
