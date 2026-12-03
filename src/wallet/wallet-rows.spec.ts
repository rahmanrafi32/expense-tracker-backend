import { walletOfRow, walletRowsWhere } from './wallet-rows';

// City Bank is the main wallet; bKash was added later.
const city = { id: 'city', isMain: true };
const bkash = { id: 'bkash', isMain: false };
const wallets = [city, bkash];

describe('walletOfRow', () => {
  it('puts a row in the wallet it names', () => {
    expect(walletOfRow(wallets, { walletId: 'bkash' })).toBe(bkash);
    expect(walletOfRow(wallets, { walletId: 'city' })).toBe(city);
  });

  it('puts a row without a wallet, or naming one not in the book, in the main wallet', () => {
    expect(walletOfRow(wallets, { walletId: null })).toBe(city);
    expect(walletOfRow(wallets, { walletId: 'gone' })).toBe(city);
  });

  it('is null while the book has no wallets', () => {
    expect(walletOfRow([], { walletId: null })).toBeNull();
  });
});

describe('walletRowsWhere', () => {
  it('selects a non-main wallet’s rows by its id', () => {
    expect(walletRowsWhere({ ...bkash, bookId: 'book' })).toEqual({
      walletId: 'bkash',
    });
  });

  it('selects the main wallet’s rows: its own and every row without a wallet', () => {
    expect(walletRowsWhere({ ...city, bookId: 'book' })).toEqual({
      bookId: 'book',
      OR: [{ walletId: null }, { walletId: 'city' }],
    });
  });
});
