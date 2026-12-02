import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** Where a row sits: its book, its payment method and its moment. */
export type WalletRowPlace = {
  bookId: string;
  paymentMethodId: string;
  date: Date;
};

/**
 * Rejects a row that its payment method's wallet can't take:
 * - **Before the wallet started.** A non-main wallet starts at the moment it was added, and its
 *   opening balance already includes everything before then, so an earlier row with its method
 *   would be counted twice. (By the wallet rule it would silently land in the main wallet.)
 * - **In an archived wallet.** An archived wallet is hidden at a zero balance; a new row there
 *   would leave a hidden balance and the visible wallets would no longer add up to the book.
 *
 * The main wallet holds all history and is never archived, so it takes any row.
 *
 * Pass `previous` when a row is edited: a row that stays where it already was (before the
 * wallet started, or inside it) is allowed, so old rows can still be corrected.
 */
export async function assertWalletTakesRow(
  db: Prisma.TransactionClient,
  row: WalletRowPlace,
  previous?: Omit<WalletRowPlace, 'bookId'>,
): Promise<void> {
  const wallet = await db.bookWallet.findFirst({
    where: {
      bookId: row.bookId,
      paymentMethodId: row.paymentMethodId,
      isMain: false,
    },
    select: {
      startsAt: true,
      archivedAt: true,
      paymentMethod: { select: { name: true } },
    },
  });
  if (!wallet?.startsAt) return;

  const startsAt = wallet.startsAt;
  const inWallet = (date: Date) => date >= startsAt;
  const sameMethod = previous?.paymentMethodId === row.paymentMethodId;
  const name = wallet.paymentMethod.name;

  if (!inWallet(row.date)) {
    if (sameMethod && !inWallet(previous.date)) return;
    throw new BadRequestException(
      `${name} wasn't a wallet in this book yet on this date. Pick a later date or another wallet`,
    );
  }

  if (wallet.archivedAt) {
    if (sameMethod && inWallet(previous.date)) return;
    throw new BadRequestException(
      `${name} is archived in this book. Unarchive it to record money in it, or pick another wallet`,
    );
  }
}
