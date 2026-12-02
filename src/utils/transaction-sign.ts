import { Prisma, TransactionType } from '@prisma/client';

/** A row's type and amount: enough to know how it moves its book's balance. */
export type SignedRow = {
  type: TransactionType;
  amount: Prisma.Decimal.Value;
};

/**
 * One group of a `transaction.groupBy({ by: ['type'], _sum: { amount: true } })` result. Prisma
 * types `_sum` as optional when the groupBy also has an `orderBy`.
 */
export type TypeTotal = {
  type: TransactionType;
  _sum?: { amount?: Prisma.Decimal | null };
};

/**
 * Whether a row of this type adds money to its book. Every type moves the balance, but only
 * INCOME and EXPENSE are ordinary income and spending; transfers and opening balances must
 * never be counted as either.
 */
export function isMoneyIn(type: TransactionType): boolean {
  switch (type) {
    case TransactionType.INCOME:
    case TransactionType.TRANSFER_IN:
    case TransactionType.OPENING_BALANCE:
      return true;
    case TransactionType.EXPENSE:
    case TransactionType.TRANSFER_OUT:
      return false;
    default:
      return assertNever(type);
  }
}

/** Every type that adds money to its book, for queries that must sign rows in SQL. */
export const MONEY_IN_TYPES: readonly TransactionType[] =
  Object.values(TransactionType).filter(isMoneyIn);

/** The row's effect on its book's balance: the amount for money in, its negation for money out. */
export function signedAmount(
  type: TransactionType,
  amount: Prisma.Decimal.Value,
): Prisma.Decimal {
  const value = new Prisma.Decimal(amount);
  return isMoneyIn(type) ? value : value.negated();
}

/** The net balance change of a set of rows. */
export function sumSigned(rows: readonly SignedRow[]): Prisma.Decimal {
  return rows.reduce(
    (total, row) => total.plus(signedAmount(row.type, row.amount)),
    new Prisma.Decimal(0),
  );
}

/** The summed amount of one type in a groupBy-by-type result, or 0 when the type is absent. */
export function typeTotal(
  totals: readonly TypeTotal[],
  type: TransactionType,
): Prisma.Decimal {
  return new Prisma.Decimal(
    totals.find((total) => total.type === type)?._sum?.amount ?? 0,
  );
}

/** The net balance change of a groupBy-by-type result, counting every type with its sign. */
export function netOfTypeTotals(totals: readonly TypeTotal[]): Prisma.Decimal {
  return totals.reduce(
    (net, total) => net.plus(signedAmount(total.type, total._sum?.amount ?? 0)),
    new Prisma.Decimal(0),
  );
}

function assertNever(value: never): never {
  throw new Error(`Unhandled transaction type: ${String(value)}`);
}
