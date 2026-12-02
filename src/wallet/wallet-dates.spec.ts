import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertWalletExistedOn } from './wallet-dates';

// bKash was added to the book at 2:30 PM in Dhaka.
const startsAt = new Date('2026-12-02T08:30:00.000Z');
const bkash = { startsAt, paymentMethod: { name: 'bKash' } };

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

describe('assertWalletExistedOn', () => {
  it('looks for a non-main wallet of the method that started after the row', async () => {
    const { db: client, findFirst } = db(null);
    await assertWalletExistedOn(client, row('2026-12-02T11:00:00.000Z'));
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        bookId: 'book',
        paymentMethodId: 'bkash',
        isMain: false,
        startsAt: { gt: new Date('2026-12-02T11:00:00.000Z') },
      },
      select: { startsAt: true, paymentMethod: { select: { name: true } } },
    });
  });

  it('accepts a row once the wallet exists, or in the main wallet at any date', async () => {
    await expect(
      assertWalletExistedOn(db(null).db, row('2026-12-02T11:00:00.000Z')),
    ).resolves.toBeUndefined();
  });

  it('rejects a row dated before its wallet started', async () => {
    await expect(
      assertWalletExistedOn(db(bkash).db, row('2026-12-02T03:00:00.000Z')),
    ).rejects.toEqual(
      new BadRequestException(
        "bKash wasn't a wallet in this book yet on this date. Pick a later date or another wallet",
      ),
    );
  });

  it('lets an edit keep history from before the wallet with the same method', async () => {
    await expect(
      assertWalletExistedOn(db(bkash).db, row('2026-11-06T06:00:00.000Z'), {
        paymentMethodId: 'bkash',
        date: new Date('2026-11-05T06:00:00.000Z'),
      }),
    ).resolves.toBeUndefined();
  });

  it('rejects an edit that moves a row into the wallet before it started', async () => {
    // Was City Bank last month; switching it to bKash would count it twice.
    await expect(
      assertWalletExistedOn(db(bkash).db, row('2026-11-05T06:00:00.000Z'), {
        paymentMethodId: 'city',
        date: new Date('2026-11-05T06:00:00.000Z'),
      }),
    ).rejects.toThrow("bKash wasn't a wallet");
    // Was in bKash after it started; moving it back before the start would leave the wallet.
    await expect(
      assertWalletExistedOn(db(bkash).db, row('2026-12-01T06:00:00.000Z'), {
        paymentMethodId: 'bkash',
        date: new Date('2026-12-02T11:00:00.000Z'),
      }),
    ).rejects.toThrow("bKash wasn't a wallet");
  });
});
