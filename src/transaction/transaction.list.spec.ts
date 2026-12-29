import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { TransactionService } from './transaction.service';

const WALLETS = [
  { id: 'city', isMain: true, name: 'City Bank' },
  { id: 'bkash', isMain: false, name: 'bKash' },
];

/** What the labels query returns for the transfer's row; the others have no linked records. */
const TOP_UP_LABELS = {
  transferId: 'transfer',
  fee: new Prisma.Decimal('0'),
  fromBookId: 'book',
  toBookId: 'book',
  fromBook: 'Expense',
  toBook: 'Expense',
  fromWallet: 'City Bank',
  toWallet: 'bKash',
};

const ROWS = [
  {
    id: 'top-up',
    type: 'TRANSFER_OUT',
    paymentMethodId: 'city-pm',
    walletId: null,
    date: new Date('2026-12-02T09:00:00Z'),
  },
  {
    id: 'lunch',
    type: 'EXPENSE',
    paymentMethodId: 'bkash-pm',
    walletId: 'bkash',
    date: new Date('2026-12-02T10:00:00Z'),
  },
  {
    id: 'morning',
    type: 'EXPENSE',
    paymentMethodId: 'bkash-pm',
    walletId: null,
    date: new Date('2026-12-02T04:00:00Z'),
  },
];

const NO_LABELS = Object.fromEntries(
  [
    'categoryId',
    'methodId',
    'loanId',
    'repaymentId',
    'dpsId',
    'paidPremiumId',
    'payoutPremiumId',
    'feeTransferId',
    'transferId',
    'deletedFromBookName',
    'deletedToBookName',
    'deletedFromWalletName',
    'deletedToWalletName',
    'fromMethod',
    'toMethod',
  ].map((column) => [column, null]),
);

function setup(wallets: unknown[] = WALLETS) {
  const findMany = jest.fn().mockResolvedValue(ROWS);
  const groupBy = jest.fn().mockResolvedValue([
    { type: 'INCOME', _sum: { amount: new Prisma.Decimal('500') } },
    { type: 'EXPENSE', _sum: { amount: new Prisma.Decimal('80') } },
    { type: 'TRANSFER_OUT', _sum: { amount: new Prisma.Decimal('2000') } },
  ]);
  const prisma = {
    book: { findFirst: jest.fn().mockResolvedValue({ id: 'book' }) },
    bookWallet: { findMany: jest.fn().mockResolvedValue(wallets) },
    transaction: { findMany, groupBy },
    $queryRaw: jest.fn((query: Prisma.Sql) =>
      Promise.resolve(
        query.sql.includes('ledger')
          ? []
          : ROWS.map(({ id }) => ({
              ...NO_LABELS,
              ...(id === 'top-up' ? TOP_UP_LABELS : {}),
              id,
            })),
      ),
    ),
  };
  const service = new TransactionService(
    prisma as unknown as PrismaService,
    {} as BalanceService,
    {} as AllocationService,
  );
  const list = (filters: { type?: string; walletId?: string } = {}) =>
    service.findAllByBook(
      'user',
      'book',
      undefined,
      20,
      undefined,
      filters.type,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      filters.walletId,
    );
  const where = () =>
    (findMany.mock.calls[0] as [{ where: Prisma.TransactionWhereInput }])[0]
      .where;
  return { list, where, findMany };
}

describe('GET /transactions with wallets and transfers', () => {
  it('labels each row with its wallet and each transfer leg with its other side', async () => {
    const { list } = setup();
    const { data, totalIncome, totalExpense } = await list();

    expect(data.map((row) => [row.id, row.wallet])).toEqual([
      ['top-up', { id: 'city', name: 'City Bank' }],
      ['lunch', { id: 'bkash', name: 'bKash' }],
      // Paid by bKash before bKash became a wallet: no wallet id, so the main wallet's.
      ['morning', { id: 'city', name: 'City Bank' }],
    ]);
    expect(data[0].transfer).toEqual({
      id: 'transfer',
      direction: 'OUT',
      otherBookId: 'book',
      otherBookName: 'Expense',
      otherPaymentMethodName: 'bKash',
      fee: '0.00',
    });
    expect(data[1].transfer).toBeNull();
    // Transfers are never income or spending.
    expect(String(totalIncome)).toBe('500');
    expect(String(totalExpense)).toBe('80');
  });

  it('never includes relations: each would add a wait on the database', async () => {
    const { list, findMany } = setup();
    await list();
    expect(findMany).toHaveBeenCalledWith(
      expect.not.objectContaining({ include: expect.anything() as unknown }),
    );
  });

  it('shows a same-book transfer once, as its outgoing leg', async () => {
    const { list, where } = setup();
    await list();
    expect(where().AND).toEqual([
      {
        OR: [
          { type: { not: 'TRANSFER_IN' } },
          // From a book that was deleted.
          { transfer: { is: { fromBookId: null } } },
          { transfer: { is: { fromBookId: { not: 'book' } } } },
        ],
      },
    ]);
  });

  it('lists exactly the rows behind a non-main wallet’s balance', async () => {
    const { list, where } = setup();
    await list({ walletId: 'bkash' });
    expect(where().AND).toEqual([{ walletId: 'bkash' }]);
  });

  it('lists the main wallet as its own rows and every row without a wallet', async () => {
    const { list, where } = setup();
    await list({ walletId: 'city' });
    expect(where().AND).toEqual([
      { bookId: 'book', OR: [{ walletId: null }, { walletId: 'city' }] },
    ]);
  });

  it('filters both directions of transfers', async () => {
    const { list, where } = setup();
    await list({ type: 'TRANSFER' });
    expect(where().type).toEqual({ in: ['TRANSFER_OUT', 'TRANSFER_IN'] });
  });

  it('rejects a wallet of another book', async () => {
    const { list } = setup();
    await expect(list({ walletId: 'elsewhere' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('has no wallet on rows while the book has no wallets', async () => {
    const { list } = setup([]);
    const { data } = await list();
    expect(data.every((row) => row.wallet === null)).toBe(true);
  });
});
