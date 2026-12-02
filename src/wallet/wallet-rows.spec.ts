import {
  mainWalletRowsWhere,
  walletOfRow,
  walletRowsWhere,
} from './wallet-rows';

// City Bank is the main wallet; bKash was added at 2:30 PM in Dhaka on Dec 2.
const startsAt = new Date('2026-12-02T08:30:00.000Z');
const city = {
  id: 'city',
  paymentMethodId: 'city-pm',
  isMain: true,
  startsAt: null,
};
const bkash = {
  id: 'bkash',
  paymentMethodId: 'bkash-pm',
  isMain: false,
  startsAt,
};
const wallets = [city, bkash];

describe('walletOfRow', () => {
  it('puts a row of the wallet’s method from its start in that wallet', () => {
    expect(
      walletOfRow(wallets, { paymentMethodId: 'bkash-pm', date: startsAt }),
    ).toBe(bkash);
  });

  it('keeps earlier rows of that method, other methods and rows without one in the main wallet', () => {
    for (const row of [
      { paymentMethodId: 'bkash-pm', date: new Date('2026-12-02T04:00:00Z') },
      { paymentMethodId: 'card-pm', date: new Date('2026-12-03T04:00:00Z') },
      { paymentMethodId: null, date: new Date('2026-12-03T04:00:00Z') },
    ])
      expect(walletOfRow(wallets, row)).toBe(city);
  });

  it('is null while the book has no wallets', () => {
    expect(
      walletOfRow([], { paymentMethodId: 'city-pm', date: startsAt }),
    ).toBeNull();
  });
});

describe('wallet row filters', () => {
  it('selects a non-main wallet’s rows by method and start', () => {
    expect(walletRowsWhere({ ...bkash, bookId: 'book' })).toEqual({
      bookId: 'book',
      paymentMethodId: 'bkash-pm',
      date: { gte: startsAt },
    });
  });

  it('selects the main wallet’s rows as everything the others do not take, keeping rows without a method', () => {
    expect(mainWalletRowsWhere('book', [bkash])).toEqual({
      bookId: 'book',
      AND: [
        {
          OR: [
            { paymentMethodId: null },
            { paymentMethodId: { not: 'bkash-pm' } },
            { date: { lt: startsAt } },
          ],
        },
      ],
    });
  });
});
