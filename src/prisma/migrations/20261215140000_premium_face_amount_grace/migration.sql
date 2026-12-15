-- "Sum assured" is called the face amount; renaming keeps the values already entered.
ALTER TABLE "Premium" RENAME COLUMN "sumAssured" TO "faceAmount";

-- Days after a due date the insurer still accepts a premium: 30, or 15 for monthly premiums.
ALTER TABLE "Premium" ADD COLUMN "graceDays" INTEGER NOT NULL DEFAULT 30;
UPDATE "Premium" SET "graceDays" = 15 WHERE "frequency" = 'MONTHLY';
