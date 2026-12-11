-- An emergency withdrawal or repayment can be a transfer to or from another book (cash taken
-- from the savings bank at an ATM into the day-to-day Cash wallet). Such an entry has no
-- category: the money is categorized where it is finally spent. Existing entries keep theirs.
ALTER TABLE "EmergencyFund" ALTER COLUMN "categoryId" DROP NOT NULL;
