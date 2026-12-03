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
    select: GUARD_FIELDS,
  });
  if (!wallet?.startsAt) return { date: row.date, walletId: null };
  const date = admitRow(wallet, row, {
    sameWallet: previous?.paymentMethodId === row.paymentMethodId,
    previousDate: previous?.date,
  });
  // An edited row that stays before the wallet's start stays in the main wallet.
  return { date, walletId: date >= wallet.startsAt ? wallet.id : null };
}

/** Where a request puts a row: a wallet (current apps) or a payment method (older apps). */
export type RowWalletRequest = {
  walletId?: string | null;
  paymentMethodId?: string | null;
};

/** Where a row is saved, with the payment method older apps still read (null for none). */
export type PlacedRow = RowWallet & { paymentMethodId: string | null };

/**
 * Places a new or edited row in its wallet and checks the wallet can take it (see
 * `assertWalletTakesRow` for the rules).
 * - `walletId`: the wallet must be in the row's book. The main wallet is saved as null, like
 *   every main-wallet row; the row keeps the wallet's payment method if it has one.
 * - otherwise `paymentMethodId` (apps from before wallet ids): the method must be the user's or
 *   built in, and the row goes in that method's wallet, as before.
 * - neither: the main wallet.
 *
 * `previous` is the row before an edit: staying in the same wallet is always allowed.
 */
export async function placeRow(
  db: Prisma.TransactionClient,
  userId: string,
  row: Omit<WalletRowPlace, 'paymentMethodId'> & RowWalletRequest,
  previous?: {
    walletId: string | null;
    paymentMethodId: string | null;
    date: Date;
  },
): Promise<PlacedRow> {
  if (row.walletId) {
    const wallet = await db.bookWallet.findFirst({
      where: { id: row.walletId, bookId: row.bookId },
      select: { ...GUARD_FIELDS, isMain: true, paymentMethodId: true },
    });
    if (!wallet)
      throw new BadRequestException(
        "That wallet isn't in this book. Pick one of the book's wallets",
      );
    const paymentMethodId = wallet.paymentMethodId;
    if (wallet.isMain)
      return { date: row.date, walletId: null, paymentMethodId };
    const date = admitRow(wallet, row, {
      sameWallet: previous?.walletId === wallet.id,
      previousDate: previous?.date,
    });
    return { date, walletId: wallet.id, paymentMethodId };
  }

  if (row.paymentMethodId) {
    const method = await db.paymentMethod.findFirst({
      where: {
        id: row.paymentMethodId,
        OR: [{ userId }, { isDefault: true, userId: null }],
      },
      select: { id: true },
    });
    if (!method) throw new BadRequestException('Payment method not found');
    const placed = await assertWalletTakesRow(
      db,
      { ...row, paymentMethodId: method.id },
      previous?.paymentMethodId
        ? { paymentMethodId: previous.paymentMethodId, date: previous.date }
        : undefined,
    );
    return { ...placed, paymentMethodId: method.id };
  }

  return { date: row.date, walletId: null, paymentMethodId: null };
}

const GUARD_FIELDS = {
  id: true,
  startsAt: true,
  archivedAt: true,
  name: true,
} as const;

type GuardWallet = {
  startsAt: Date | null;
  archivedAt: Date | null;
  name: string;
};

/**
 * The date a non-main wallet takes the row at, or an error when it can't take it. `sameWallet`
 * with `previousDate` describes an edited row that was already in this wallet (by its method or
 * id), which may stay where it was.
 */
function admitRow(
  wallet: GuardWallet,
  row: { date: Date; dateOnly?: boolean },
  previous: { sameWallet: boolean; previousDate?: Date },
): Date {
  const startsAt = wallet.startsAt;
  if (!startsAt) return row.date;
  const inWallet = (date: Date) => date >= startsAt;
  const edited = previous.previousDate !== undefined;
  const stayed = previous.sameWallet && edited;
  const name = wallet.name;

  let date = row.date;
  if (!inWallet(date)) {
    if (stayed && !inWallet(previous.previousDate!)) return date;
    if (
      startsAt.getTime() - date.getTime() > CLOCK_SKEW_MS &&
      !(row.dateOnly && startedThatDay(startsAt, date) && !edited)
    )
      throw new BadRequestException(
        `${name} wasn't a wallet in this book yet on this date. Pick a later date or another wallet`,
      );
    date = startsAt;
  }

  if (wallet.archivedAt && !(stayed && inWallet(previous.previousDate!)))
    throw new BadRequestException(
      `${name} is archived in this book. Unarchive it to record money in it, or pick another wallet`,
    );
  return date;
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
