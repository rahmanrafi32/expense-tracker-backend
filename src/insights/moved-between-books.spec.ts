import { BookType, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { InsightsService } from './insights.service';
import { groupMovedBetweenBooks, TransferLeg } from './moved-between-books';

const EXPENSE = 'expense';
const UCB = 'ucb';
const BRAC = 'brac';
const TRIP = 'trip';

const books = {
  [EXPENSE]: { name: 'Expense', type: BookType.OPERATING },
  [UCB]: { name: 'UCB tracker', type: BookType.ESCROW },
  [BRAC]: { name: 'BRAC savings', type: BookType.ESCROW },
  [TRIP]: { name: 'Trip', type: BookType.OPERATING },
};

/** A leg of a transfer between two books (null: a deleted book, named `deletedName`). */
function leg(
  type: 'TRANSFER_OUT' | 'TRANSFER_IN',
  amount: string,
  from: keyof typeof books | null,
  to: keyof typeof books | null,
  deletedName: string | null = null,
  /** What the receiving book shared into its sinking funds. */
  intoFunds: string[] = [],
): TransferLeg {
  return {
    type,
    amount: new Prisma.Decimal(amount),
    transfer: {
      fromBookId: from,
      toBookId: to,
      deletedFromBookName: from ? null : deletedName,
      deletedToBookName: to ? null : deletedName,
      fromBook: from ? books[from] : null,
      toBook: to ? books[to] : null,
      legs: [
        {
          allocationBatch: intoFunds.length
            ? {
                allocations: intoFunds.map((amount) => ({
                  amount: new Prisma.Decimal(amount),
                })),
              }
            : null,
        },
      ],
    },
  };
}

const amounts = (moved: { bookName: string; amount: Prisma.Decimal }[]) =>
  moved.map((book) => [book.bookName, book.amount.toFixed(2)]);

describe('Money moved between books', () => {
  it('counts what a savings book shared into its sinking funds as set aside for bills', () => {
    const moved = groupMovedBetweenBooks(EXPENSE, [
      // ৳13,200 to UCB tracker: ৳6,600 and ৳4,400 into two insurance funds, ৳2,200 left over.
      leg('TRANSFER_OUT', '13200', EXPENSE, UCB, null, ['6600', '4400']),
      // ৳5,000 to BRAC savings, not shared into any fund.
      leg('TRANSFER_OUT', '5000', EXPENSE, BRAC),
      // Money back from UCB tracker is never set aside for bills.
      leg('TRANSFER_IN', '1000', UCB, EXPENSE, null, ['1000']),
    ]);
    expect(
      moved.out.map((book) => [
        book.bookName,
        book.amount.toFixed(2),
        book.forBills.toFixed(2),
      ]),
    ).toEqual([
      ['UCB tracker', '13200.00', '11000.00'],
      ['BRAC savings', '5000.00', '0.00'],
    ]);
    expect(moved.in[0].forBills.toFixed(2)).toBe('0.00');
  });

  it('totals each savings book on its own line, biggest first', () => {
    const moved = groupMovedBetweenBooks(EXPENSE, [
      leg('TRANSFER_OUT', '5000', EXPENSE, BRAC),
      leg('TRANSFER_OUT', '13200', EXPENSE, UCB),
      leg('TRANSFER_OUT', '1000', EXPENSE, UCB),
    ]);
    expect(amounts(moved.out)).toEqual([
      ['UCB tracker', '14200.00'],
      ['BRAC savings', '5000.00'],
    ]);
    expect(moved.out[0]).toMatchObject({
      bookId: UCB,
      bookType: BookType.ESCROW,
    });
    expect(moved.in).toEqual([]);
  });

  it('lists money taken back from savings separately, not netted', () => {
    const moved = groupMovedBetweenBooks(EXPENSE, [
      leg('TRANSFER_OUT', '13200', EXPENSE, UCB),
      leg('TRANSFER_IN', '5000', UCB, EXPENSE),
    ]);
    expect(amounts(moved.out)).toEqual([['UCB tracker', '13200.00']]);
    expect(amounts(moved.in)).toEqual([['UCB tracker', '5000.00']]);
  });

  it('keeps the type of an ordinary book, so it is not shown as savings', () => {
    const moved = groupMovedBetweenBooks(EXPENSE, [
      leg('TRANSFER_OUT', '2000', EXPENSE, TRIP),
    ]);
    expect(moved.out[0]).toMatchObject({
      bookName: 'Trip',
      bookType: BookType.OPERATING,
    });
  });

  it('leaves out transfers between two wallets of the same book', () => {
    const moved = groupMovedBetweenBooks(EXPENSE, [
      leg('TRANSFER_OUT', '2000', EXPENSE, EXPENSE),
      leg('TRANSFER_IN', '2000', EXPENSE, EXPENSE),
    ]);
    expect(moved).toEqual({ out: [], in: [] });
  });

  it('names a deleted book by the name kept on the transfer', () => {
    const moved = groupMovedBetweenBooks(EXPENSE, [
      leg('TRANSFER_OUT', '700', EXPENSE, null, 'Old savings'),
    ]);
    expect(moved.out).toEqual([
      {
        bookId: null,
        bookName: 'Old savings',
        bookType: null,
        amount: new Prisma.Decimal('700'),
        forBills: new Prisma.Decimal('0'),
      },
    ]);
  });

  it('is returned by the monthly overview without changing income, spending or balances', async () => {
    const sum = (type: string, amount: string) => ({
      type,
      _sum: { amount: new Prisma.Decimal(amount) },
    });
    const groupBy = jest
      .fn()
      .mockResolvedValueOnce([
        sum('INCOME', '90000'),
        sum('EXPENSE', '40000'),
        sum('TRANSFER_OUT', '18200'),
        sum('TRANSFER_IN', '5000'),
      ])
      .mockResolvedValue([]);
    const findMany = jest
      .fn()
      .mockResolvedValue([
        leg('TRANSFER_OUT', '13200', EXPENSE, UCB),
        leg('TRANSFER_OUT', '5000', EXPENSE, BRAC),
        leg('TRANSFER_IN', '5000', UCB, EXPENSE),
      ]);
    const prisma = {
      book: { findFirst: jest.fn().mockResolvedValue({ id: EXPENSE }) },
      transaction: {
        groupBy,
        findMany,
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      },
    };
    const service = new InsightsService(prisma as unknown as PrismaService);

    const result = await service.getMonthlyOverview('user', {
      bookId: EXPENSE,
      month: 1,
      year: 2027,
    });

    expect(result).toMatchObject({
      totalIncome: 90000,
      totalExpense: 40000,
      netSavings: 50000,
      // 90,000 − 40,000 − 18,200 + 5,000
      closingBalance: 36800,
      movedOut: [
        {
          bookId: UCB,
          bookName: 'UCB tracker',
          bookType: 'ESCROW',
          amount: 13200,
        },
        {
          bookId: BRAC,
          bookName: 'BRAC savings',
          bookType: 'ESCROW',
          amount: 5000,
        },
      ],
      movedIn: [{ bookId: UCB, amount: 5000 }],
    });
    const [query] = findMany.mock.calls[0] as [
      { where: { bookId: string; transferId: unknown } },
    ];
    expect(query.where).toMatchObject({
      bookId: EXPENSE,
      transferId: { not: null },
    });
  });
});
