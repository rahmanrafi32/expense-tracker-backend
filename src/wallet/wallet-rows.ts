import { Prisma } from '@prisma/client';

/** What the row-to-wallet rule needs to know about a wallet. */
export type WalletPlace = {
  id: string;
  paymentMethodId: string;
  isMain: boolean;
  startsAt: Date | null;
};

/** The rows of a non-main wallet: its method, from the moment it started. */
export function walletRowsWhere(wallet: {
  bookId: string;
  paymentMethodId: string;
  startsAt: Date | null;
}): Prisma.TransactionWhereInput {
  return {
    bookId: wallet.bookId,
    paymentMethodId: wallet.paymentMethodId,
    date: { gte: wallet.startsAt ?? undefined },
  };
}

/**
 * The rows of a book's main wallet: every row not taken by one of the `others` (the book's
 * non-main wallets, archived ones included). Rows with no payment method stay in the main
 * wallet; `{ not: id }` alone would drop them, as SQL `<>` never matches null.
 */
export function mainWalletRowsWhere(
  bookId: string,
  others: readonly Pick<WalletPlace, 'paymentMethodId' | 'startsAt'>[],
): Prisma.TransactionWhereInput {
  return {
    bookId,
    AND: others.map((other) => ({
      OR: [
        { paymentMethodId: null },
        { paymentMethodId: { not: other.paymentMethodId } },
        ...(other.startsAt ? [{ date: { lt: other.startsAt } }] : []),
      ],
    })),
  };
}

/**
 * The wallet a row belongs to: the non-main wallet of its method if the row is dated from that
 * wallet's start, otherwise the main wallet. Null while the book has no wallets.
 */
export function walletOfRow<W extends WalletPlace>(
  wallets: readonly W[],
  row: { paymentMethodId: string | null; date: Date },
): W | null {
  const own = wallets.find(
    (wallet) =>
      !wallet.isMain &&
      wallet.paymentMethodId === row.paymentMethodId &&
      wallet.startsAt !== null &&
      row.date >= wallet.startsAt,
  );
  return own ?? wallets.find((wallet) => wallet.isMain) ?? null;
}
