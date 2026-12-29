import { LoanDirection, Prisma } from '@prisma/client';
import type { TransferOfLeg } from '../transfer/transfer-leg';

type Named = { id: string; name: string };

/** The names a transactions list shows on a row, from the records the row is linked to. */
export type TransactionLabels = {
  category: Named | null;
  paymentMethod: Named | null;
  loan: { id: string; personName: string; direction: LoanDirection } | null;
  loanRepayment: { id: string } | null;
  dps: { id: string; bankName: string } | null;
  /** The premium the row paid; for a transfer, the one either of its legs paid. */
  paidPremium: Named | null;
  /** The premium the row is the payout of. */
  premiumPayout: Named | null;
  transfer: TransferOfLeg | null;
  transferFeeFor: { id: string } | null;
};

type LabelRow = {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  methodId: string | null;
  methodName: string | null;
  loanId: string | null;
  loanPerson: string | null;
  loanDirection: LoanDirection | null;
  repaymentId: string | null;
  dpsId: string | null;
  dpsBank: string | null;
  paidPremiumId: string | null;
  paidPremiumName: string | null;
  payoutPremiumId: string | null;
  payoutPremiumName: string | null;
  feeTransferId: string | null;
  transferId: string | null;
  fee: Prisma.Decimal | null;
  fromBookId: string | null;
  toBookId: string | null;
  deletedFromBookName: string | null;
  deletedToBookName: string | null;
  deletedFromWalletName: string | null;
  deletedToWalletName: string | null;
  fromBook: string | null;
  toBook: string | null;
  fromMethod: string | null;
  toMethod: string | null;
  fromWallet: string | null;
  toWallet: string | null;
};

/**
 * The labels of a page of rows, by row id, in one query. A Prisma `include` of the same relations
 * sends about 18 queries, one after another inside a transaction, so a page took over a second
 * when the database was 50 ms away.
 */
export async function loadTransactionLabels(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  transactionIds: string[],
): Promise<Map<string, TransactionLabels>> {
  if (transactionIds.length === 0) return new Map();

  const rows = await db.$queryRaw<LabelRow[]>(Prisma.sql`
    SELECT
      t."id",
      c."id" AS "categoryId", c."name" AS "categoryName",
      pm."id" AS "methodId", pm."name" AS "methodName",
      l."id" AS "loanId", l."personName" AS "loanPerson",
      l."direction"::text AS "loanDirection",
      lr."id" AS "repaymentId",
      d."id" AS "dpsId", d."bankName" AS "dpsBank",
      COALESCE(own."id", leg."id") AS "paidPremiumId",
      COALESCE(own."name", leg."name") AS "paidPremiumName",
      payout."id" AS "payoutPremiumId", payout."name" AS "payoutPremiumName",
      fee."id" AS "feeTransferId",
      tr."id" AS "transferId", tr."fee", tr."fromBookId", tr."toBookId",
      tr."deletedFromBookName", tr."deletedToBookName",
      tr."deletedFromWalletName", tr."deletedToWalletName",
      fb."name" AS "fromBook", tb."name" AS "toBook",
      fm."name" AS "fromMethod", tm."name" AS "toMethod",
      fw."name" AS "fromWallet", tw."name" AS "toWallet"
    FROM "Transaction" t
    LEFT JOIN "Category" c ON c."id" = t."categoryId"
    LEFT JOIN "PaymentMethod" pm ON pm."id" = t."paymentMethodId"
    LEFT JOIN "Loan" l ON l."id" = t."loanId"
    LEFT JOIN "LoanRepayment" lr ON lr."transactionId" = t."id"
    LEFT JOIN "Dps" d ON d."id" = t."dpsId"
    LEFT JOIN "PremiumPayment" pp ON pp."transactionId" = t."id"
    LEFT JOIN "Premium" own ON own."id" = pp."premiumId"
    LEFT JOIN "Premium" payout ON payout."id" = t."premiumPayoutId"
    LEFT JOIN "Transfer" fee ON fee."feeTransactionId" = t."id"
    LEFT JOIN "Transfer" tr ON tr."id" = t."transferId"
    LEFT JOIN "Book" fb ON fb."id" = tr."fromBookId"
    LEFT JOIN "Book" tb ON tb."id" = tr."toBookId"
    LEFT JOIN "PaymentMethod" fm ON fm."id" = tr."fromPaymentMethodId"
    LEFT JOIN "PaymentMethod" tm ON tm."id" = tr."toPaymentMethodId"
    LEFT JOIN "BookWallet" fw ON fw."id" = tr."fromWalletId"
    LEFT JOIN "BookWallet" tw ON tw."id" = tr."toWalletId"
    -- The premium a transfer paid is linked to its outgoing leg; both legs show it.
    LEFT JOIN LATERAL (
      SELECT p."id", p."name"
      FROM "Transaction" other
      JOIN "PremiumPayment" paid ON paid."transactionId" = other."id"
      JOIN "Premium" p ON p."id" = paid."premiumId"
      WHERE other."transferId" = tr."id"
      LIMIT 1
    ) leg ON TRUE
    WHERE t."id" IN (${Prisma.join(transactionIds)})
  `);

  return new Map(rows.map((row) => [row.id, toLabels(row)]));
}

function toLabels(row: LabelRow): TransactionLabels {
  return {
    category: named(row.categoryId, row.categoryName),
    paymentMethod: named(row.methodId, row.methodName),
    loan:
      row.loanId !== null
        ? {
            id: row.loanId,
            personName: row.loanPerson!,
            direction: row.loanDirection!,
          }
        : null,
    loanRepayment: row.repaymentId !== null ? { id: row.repaymentId } : null,
    dps: row.dpsId !== null ? { id: row.dpsId, bankName: row.dpsBank! } : null,
    paidPremium: named(row.paidPremiumId, row.paidPremiumName),
    premiumPayout: named(row.payoutPremiumId, row.payoutPremiumName),
    transfer:
      row.transferId !== null
        ? {
            id: row.transferId,
            fee: row.fee!,
            fromBookId: row.fromBookId,
            toBookId: row.toBookId,
            deletedFromBookName: row.deletedFromBookName,
            deletedToBookName: row.deletedToBookName,
            deletedFromWalletName: row.deletedFromWalletName,
            deletedToWalletName: row.deletedToWalletName,
            fromBook: nameOnly(row.fromBook),
            toBook: nameOnly(row.toBook),
            fromPaymentMethod: nameOnly(row.fromMethod),
            toPaymentMethod: nameOnly(row.toMethod),
            fromWallet: nameOnly(row.fromWallet),
            toWallet: nameOnly(row.toWallet),
          }
        : null,
    transferFeeFor:
      row.feeTransferId !== null ? { id: row.feeTransferId } : null,
  };
}

const named = (id: string | null, name: string | null): Named | null =>
  id !== null ? { id, name: name! } : null;

const nameOnly = (name: string | null): { name: string } | null =>
  name !== null ? { name } : null;
