import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertWalletTakesRow } from './wallet-guard';

// bKash was added to the book at 2:30 PM in Dhaka on Dec 2.
const startsAt = new Date('2026-12-02T08:30:00.000Z');
const bkash = {
  id: 'bkash-wallet',
  startsAt,
  archivedAt: null as Date | null,
  paymentMethod: { name: 'bKash' },
};
const archived = { ...bkash, archivedAt: new Date('2026-12-10T00:00:00Z') };

function db(wallet: typeof bkash | null) {
  const findFirst = jest.fn().mockResolvedValue(wallet);
  return {
    findFirst,
    db: { bookWallet: { findFirst } } as unknown as Prisma.TransactionClient,
  };
}

const row = (date: string, paymentMethodId = 'bkash') => ({
  bookId: 'book',
  paymentMethodId,
  date: new Date(date),
});
const was = (date: string, paymentMethodId = 'bkash') => ({
  paymentMethodId,
  date: new Date(date),
});

/** Saved at `date` in bKash, or in the main wallet. */
const inBkash = (date: Date) => ({ date, walletId: 'bkash-wallet' });
const inMain = (date: string) => ({ date: new Date(date), walletId: null });

const notYet =
  "bKash wasn't a wallet in this book yet on this date. Pick a later date or another wallet";
const isArchived =
  'bKash is archived in this book. Unarchive it to record money in it, or pick another wallet';

describe('assertWalletTakesRow', () => {
  it("looks up the method's non-main wallet in the book", async () => {
    const { db: client, findFirst } = db(null);
    await assertWalletTakesRow(client, row('2026-12-02T11:00:00.000Z'));
    expect(findFirst).toHaveBeenCalledWith({
      where: { bookId: 'book', paymentMethodId: 'bkash', isMain: false },
      select: {
        id: true,
        startsAt: true,
        archivedAt: true,
        paymentMethod: { select: { name: true } },
      },
    });
  });

  it('accepts any row for the main wallet or a method with no wallet', async () => {
    await expect(
      assertWalletTakesRow(db(null).db, row('2020-01-01T00:00:00.000Z')),
    ).resolves.toEqual(inMain('2020-01-01T00:00:00.000Z'));
  });

  it('accepts a row in an active wallet from its start', async () => {
    await expect(
      assertWalletTakesRow(db(bkash).db, row('2026-12-02T08:30:00.000Z')),
    ).resolves.toEqual(inBkash(startsAt));
  });

  it('rejects a row dated before its wallet started', async () => {
    await expect(
      assertWalletTakesRow(db(bkash).db, row('2026-12-02T03:00:00.000Z')),
    ).rejects.toEqual(new BadRequestException(notYet));
  });

  it('moves a row a few seconds before the start into the wallet (phone clock behind)', async () => {
    // Recorded right after adding bKash on a phone 40 seconds behind the server.
    await expect(
      assertWalletTakesRow(db(bkash).db, row('2026-12-02T08:29:20.000Z')),
    ).resolves.toEqual(inBkash(startsAt));
    // Up to 5 minutes is allowed; more is a real earlier date.
    await expect(
      assertWalletTakesRow(db(bkash).db, row('2026-12-02T08:25:00.000Z')),
    ).resolves.toEqual(inBkash(startsAt));
    await expect(
      assertWalletTakesRow(db(bkash).db, row('2026-12-02T08:24:59.000Z')),
    ).rejects.toThrow(notYet);
  });

  it('keeps an edit of history from before the wallet at its date, even just before the start', async () => {
    await expect(
      assertWalletTakesRow(
        db(bkash).db,
        row('2026-12-02T08:29:00.000Z'),
        was('2026-12-02T08:20:00.000Z'),
      ),
    ).resolves.toEqual(inMain('2026-12-02T08:29:00.000Z'));
  });

  it('puts a date-only payment from the day the wallet was added into the wallet', async () => {
    // A loan repayment dated Dec 2 from an app that sends no time: posted at UTC midnight.
    const dateOnly = { ...row('2026-12-02T00:00:00.000Z'), dateOnly: true };
    await expect(assertWalletTakesRow(db(bkash).db, dateOnly)).resolves.toEqual(
      inBkash(startsAt),
    );
    // The same payment with a time somebody chose is really before the wallet.
    await expect(
      assertWalletTakesRow(db(bkash).db, row('2026-12-02T00:00:00.000Z')),
    ).rejects.toThrow(notYet);
  });

  it('still rejects a date-only payment from a day before the wallet was added', async () => {
    await expect(
      assertWalletTakesRow(db(bkash).db, {
        ...row('2026-11-30T00:00:00.000Z'),
        dateOnly: true,
      }),
    ).rejects.toThrow(notYet);
  });

  it('rejects a new row in an archived wallet', async () => {
    await expect(
      assertWalletTakesRow(db(archived).db, row('2026-12-12T03:00:00.000Z')),
    ).rejects.toEqual(new BadRequestException(isArchived));
  });

  it('lets an edit keep a row where it already was', async () => {
    // History from before the wallet, moved a day.
    await expect(
      assertWalletTakesRow(
        db(bkash).db,
        row('2026-11-06T06:00:00.000Z'),
        was('2026-11-05T06:00:00.000Z'),
      ),
    ).resolves.toEqual(inMain('2026-11-06T06:00:00.000Z'));
    // A row already in an archived wallet, moved a day.
    await expect(
      assertWalletTakesRow(
        db(archived).db,
        row('2026-12-04T06:00:00.000Z'),
        was('2026-12-03T06:00:00.000Z'),
      ),
    ).resolves.toEqual(inBkash(new Date('2026-12-04T06:00:00.000Z')));
  });

  it('rejects an edit that moves a row into a wallet that cannot take it', async () => {
    // City Bank last month → bKash before it started: counted twice.
    await expect(
      assertWalletTakesRow(
        db(bkash).db,
        row('2026-11-05T06:00:00.000Z'),
        was('2026-11-05T06:00:00.000Z', 'city'),
      ),
    ).rejects.toThrow(notYet);
    // In bKash → moved before bKash started: it would leave the wallet.
    await expect(
      assertWalletTakesRow(
        db(bkash).db,
        row('2026-12-01T06:00:00.000Z'),
        was('2026-12-02T11:00:00.000Z'),
      ),
    ).rejects.toThrow(notYet);
    // City Bank → an archived bKash.
    await expect(
      assertWalletTakesRow(
        db(archived).db,
        row('2026-12-04T06:00:00.000Z'),
        was('2026-12-04T06:00:00.000Z', 'city'),
      ),
    ).rejects.toThrow(isArchived);
    // History from before bKash → moved into the archived bKash.
    await expect(
      assertWalletTakesRow(
        db(archived).db,
        row('2026-12-04T06:00:00.000Z'),
        was('2026-11-05T06:00:00.000Z'),
      ),
    ).rejects.toThrow(isArchived);
  });
});
