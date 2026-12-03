import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_SKEW_MS } from '../common/posted-at';

/** Where a row sits: its book, its payment method and its moment. */
export type WalletRowPlace = {
  bookId: string;
  paymentMethodId: string;
  date: Date;
  /**
   * The row only has a calendar date, posted at that day's UTC midnight (a loan payment from an
   * app that sends no `postedAt`). Nobody chose its time.
   */
  dateOnly?: boolean;
};

/** Where a row is saved: its date and its wallet (null = the book's main wallet). */
export type RowWallet = { date: Date; walletId: string | null };

const HOUR_MS = 3_600_000;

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
 *
 * Returns the date to save and the row's wallet: the non-main wallet of its payment method when
 * the row is dated from that wallet's start, otherwise null (the main wallet). This is the rule
 * the `fill_wallet_rows` migration used for older rows; it bridges forms that still send a
 * payment method until they send a wallet. A new row is moved to the wallet's start instead of being refused
 * when its time is not really before the start:
 * - it is up to `CLOCK_SKEW_MS` before it: a wallet starts at the server's clock while rows are
 *   dated by the device's (a phone clock slightly behind, a row recorded right after adding the
 *   wallet);
 * - it is `dateOnly` and the wallet started on that calendar day somewhere in the world: a
 *   payment dated the day the wallet was added, in that wallet, happened after it was added.
 */
export async function assertWalletTakesRow(
  db: Prisma.TransactionClient,
  row: WalletRowPlace,
  previous?: Omit<WalletRowPlace, 'bookId'>,
): Promise<RowWallet> {
  const wallet = await db.bookWallet.findFirst({
    where: {
      bookId: row.bookId,
      paymentMethodId: row.paymentMethodId,
      isMain: false,
    },
    select: {
      id: true,
      startsAt: true,
      archivedAt: true,
      paymentMethod: { select: { name: true } },
    },
  });
  if (!wallet?.startsAt) return { date: row.date, walletId: null };

  const startsAt = wallet.startsAt;
  const inWallet = (date: Date) => date >= startsAt;
  const sameMethod = previous?.paymentMethodId === row.paymentMethodId;
  const name = wallet.paymentMethod.name;

  let date = row.date;
  if (!inWallet(date)) {
    if (sameMethod && !inWallet(previous.date)) return { date, walletId: null };
    if (
      startsAt.getTime() - date.getTime() > CLOCK_SKEW_MS &&
      !(row.dateOnly && startedThatDay(startsAt, date) && !previous)
    )
      throw new BadRequestException(
        `${name} wasn't a wallet in this book yet on this date. Pick a later date or another wallet`,
      );
    date = startsAt;
  }

  if (wallet.archivedAt && !(sameMethod && inWallet(previous.date)))
    throw new BadRequestException(
      `${name} is archived in this book. Unarchive it to record money in it, or pick another wallet`,
    );
  return { date, walletId: wallet.id };
}

/**
 * The wallet a row with this payment method and date is in, without the checks of
 * `assertWalletTakesRow`: for rows the server makes itself (automatic emergency repayments).
 */
export async function walletIdOfMethod(
  db: Prisma.TransactionClient,
  row: WalletRowPlace,
): Promise<string | null> {
  const wallet = await db.bookWallet.findFirst({
    where: {
      bookId: row.bookId,
      paymentMethodId: row.paymentMethodId,
      isMain: false,
      startsAt: { lte: row.date },
    },
    select: { id: true },
  });
  return wallet?.id ?? null;
}

/**
 * Whether `startsAt` falls on the calendar day of `day` (a UTC midnight) in some time zone: the
 * day starts first at UTC+14 and ends last at UTC−12.
 */
function startedThatDay(startsAt: Date, day: Date): boolean {
  const dayStart = Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate(),
  );
  return (
    startsAt.getTime() >= dayStart - 14 * HOUR_MS &&
    startsAt.getTime() < dayStart + 36 * HOUR_MS
  );
}
