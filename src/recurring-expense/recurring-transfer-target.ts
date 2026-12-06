import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** The wallet a recurring transfer sends its money to. */
export type TransferTarget = { walletId: string; bookId: string };

/**
 * Checks the wallet a recurring transfer sends money to, the way a transfer is checked when it is
 * recorded, so the user hears about a wrong target when saving it rather than each time it is
 * marked paid. It must be one of the user's active wallets, in a book with the same currency as
 * the payment's own book, and not the wallet the money is paid from (`walletId` null is the
 * book's main wallet, as on every row).
 */
export async function checkTransferTarget(
  db: Prisma.TransactionClient,
  userId: string,
  payment: { bookId: string; walletId: string | null },
  targetWalletId: string,
): Promise<TransferTarget> {
  const [book, target] = await Promise.all([
    db.book.findFirst({
      where: { id: payment.bookId, userId },
      select: { currency: true },
    }),
    db.bookWallet.findFirst({
      where: { id: targetWalletId, book: { userId } },
      select: {
        id: true,
        name: true,
        bookId: true,
        isMain: true,
        archivedAt: true,
        book: { select: { name: true, currency: true } },
      },
    }),
  ]);
  if (!book) throw new NotFoundException('Book not found');
  if (!target)
    throw new BadRequestException(
      "That wallet isn't one of yours. Pick the wallet the money goes to",
    );
  if (target.archivedAt)
    throw new BadRequestException(
      `${target.name} is archived in ${target.book.name}. Unarchive it or pick another wallet`,
    );
  if (target.book.currency !== book.currency)
    throw new BadRequestException(
      `${target.book.name} uses ${target.book.currency}. Pick a wallet in a book with the same currency`,
    );
  const sameWallet =
    target.bookId === payment.bookId &&
    (payment.walletId ? target.id === payment.walletId : target.isMain);
  if (sameWallet)
    throw new BadRequestException(
      'The money has to go to a different wallet from the one it is paid from',
    );
  return { walletId: target.id, bookId: target.bookId };
}
