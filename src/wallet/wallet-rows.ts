import { Prisma } from '@prisma/client';

/** What the row-to-wallet rule needs to know about a wallet. */
export type WalletPlace = {
  id: string;
  isMain: boolean;
};

/**
 * The rows of a wallet. A row names its wallet in `walletId`; rows without one (history from
 * before wallets, and rows recorded in the main wallet) are the main wallet's.
 */
export function walletRowsWhere(wallet: {
  id: string;
  bookId: string;
  isMain: boolean;
}): Prisma.TransactionWhereInput {
  return wallet.isMain
    ? {
        bookId: wallet.bookId,
        OR: [{ walletId: null }, { walletId: wallet.id }],
      }
    : { walletId: wallet.id };
}

/** The wallet a row belongs to: the one it names, otherwise the main wallet. Null while the book has no wallets. */
export function walletOfRow<W extends WalletPlace>(
  wallets: readonly W[],
  row: { walletId: string | null },
): W | null {
  return (
    (row.walletId && wallets.find((wallet) => wallet.id === row.walletId)) ||
    wallets.find((wallet) => wallet.isMain) ||
    null
  );
}
