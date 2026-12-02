import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** Where a row sits: its book, its payment method and its moment. */
export type WalletRowPlace = {
  bookId: string;
  paymentMethodId: string;
  date: Date;
};

/**
 * Rejects a row put in a wallet that did not exist yet on the row's date. A non-main wallet
 * starts at the moment it was added, and its opening balance already includes everything
 * before then, so an earlier row with its method would be counted twice if it went there.
 * (By the wallet rule it would silently land in the main wallet instead.) The main wallet holds
 * all history, so it accepts any date.
 *
 * Pass `previous` when a row is edited: a row that already sat before this wallet started, with
 * the same method, is history from before the wallet and stays in the main wallet, so editing
 * it (for example moving it a day) is allowed.
 */
export async function assertWalletExistedOn(
  db: Prisma.TransactionClient,
  row: WalletRowPlace,
  previous?: Omit<WalletRowPlace, 'bookId'>,
): Promise<void> {
  const wallet = await db.bookWallet.findFirst({
    where: {
      bookId: row.bookId,
      paymentMethodId: row.paymentMethodId,
      isMain: false,
      startsAt: { gt: row.date },
    },
    select: { startsAt: true, paymentMethod: { select: { name: true } } },
  });
  if (!wallet?.startsAt) return;

  const alreadyBeforeStart =
    previous?.paymentMethodId === row.paymentMethodId &&
    previous.date < wallet.startsAt;
  if (alreadyBeforeStart) return;

  throw new BadRequestException(
    `${wallet.paymentMethod.name} wasn't a wallet in this book yet on this date. Pick a later date or another wallet`,
  );
}
