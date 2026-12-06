import { BookType, Prisma, TransactionType } from '@prisma/client';

/** Money this book moved to, or received from, one other book in a period. */
export type MovedBook = {
  /** Null when that book was deleted. */
  bookId: string | null;
  bookName: string;
  /** ESCROW is a savings book. Null when that book was deleted. */
  bookType: BookType | null;
  amount: Prisma.Decimal;
};

/** A transfer leg in this book, with both ends of its transfer. */
export type TransferLeg = {
  type: TransactionType;
  amount: Prisma.Decimal;
  transfer: {
    fromBookId: string | null;
    toBookId: string | null;
    deletedFromBookName: string | null;
    deletedToBookName: string | null;
    fromBook: { name: string; type: BookType } | null;
    toBook: { name: string; type: BookType } | null;
  } | null;
};

/** What to select for `groupMovedBetweenBooks`. */
export const TRANSFER_LEG_SELECT = {
  type: true,
  amount: true,
  transfer: {
    select: {
      fromBookId: true,
      toBookId: true,
      deletedFromBookName: true,
      deletedToBookName: true,
      fromBook: { select: { name: true, type: true } },
      toBook: { select: { name: true, type: true } },
    },
  },
} satisfies Prisma.TransactionSelect;

/**
 * Totals per other book of the money `bookId` sent (`out`) and received (`in`) by transfer,
 * biggest first. A transfer between two wallets of this book moves nothing in or out of it and
 * is left out, as is a fee (an ordinary expense, so spending).
 */
export function groupMovedBetweenBooks(
  bookId: string,
  legs: TransferLeg[],
): { out: MovedBook[]; in: MovedBook[] } {
  const out = new Map<string, MovedBook>();
  const incoming = new Map<string, MovedBook>();

  for (const leg of legs) {
    const transfer = leg.transfer;
    if (!transfer) continue;
    const sent = leg.type === TransactionType.TRANSFER_OUT;
    if (!sent && leg.type !== TransactionType.TRANSFER_IN) continue;

    const other = sent
      ? {
          bookId: transfer.toBookId,
          book: transfer.toBook,
          deletedName: transfer.deletedToBookName,
        }
      : {
          bookId: transfer.fromBookId,
          book: transfer.fromBook,
          deletedName: transfer.deletedFromBookName,
        };
    if (other.bookId === bookId) continue;

    const bookName = other.book?.name ?? other.deletedName ?? 'Deleted book';
    const key = other.bookId ?? `deleted:${bookName}`;
    const totals = sent ? out : incoming;
    const current = totals.get(key);
    totals.set(key, {
      bookId: other.bookId,
      bookName,
      bookType: other.book?.type ?? null,
      amount: (current?.amount ?? new Prisma.Decimal(0)).plus(leg.amount),
    });
  }

  const biggestFirst = (totals: Map<string, MovedBook>) =>
    [...totals.values()].sort((a, b) => b.amount.comparedTo(a.amount));
  return { out: biggestFirst(out), in: biggestFirst(incoming) };
}
