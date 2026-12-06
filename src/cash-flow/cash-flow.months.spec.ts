import { BookType, Prisma, RecurringKind } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { CashFlowService } from './cash-flow.service';

const decimal = (value: string) => new Prisma.Decimal(value);

type Bill = {
  kind: RecurringKind;
  transferToWallet: { bookId: string; book: { type: BookType } } | null;
  amount: Prisma.Decimal;
  frequency: 'MONTHLY' | 'YEARLY';
  nextDueDate: Date;
};

/** A ৳13,200 monthly transfer from this book to `target`, due on the 5th. */
const savingsTo = (
  target: { bookId: string; book: { type: BookType } } | null,
): Bill => ({
  kind: RecurringKind.TRANSFER,
  transferToWallet: target,
  amount: decimal('13200'),
  frequency: 'MONTHLY',
  nextDueDate: new Date('2026-12-05T06:00:00Z'),
});

const ucbTracker = { bookId: 'ucb', book: { type: BookType.ESCROW } };

/**
 * The Expense book on 6 Dec 2026: ৳50,000 now, ৳90,000 income and ৳31,000 day-to-day spending
 * a month on average.
 */
function setup(bills: Bill[], dps: unknown[] = []) {
  const prisma = {
    book: {
      findFirst: jest.fn().mockResolvedValue({
        monthlyIncome: decimal('0'),
        expectedMonthlyExpenses: decimal('0'),
      }),
    },
    transaction: {
      groupBy: jest
        .fn()
        .mockResolvedValue([
          { type: 'INCOME', _sum: { amount: decimal('50000') } },
        ]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    reccuringExpenses: { findMany: jest.fn().mockResolvedValue(bills) },
    sinkingFund: {
      fields: { targetAmount: 'targetAmount' },
      findMany: jest.fn().mockResolvedValue([]),
    },
    loan: { findMany: jest.fn().mockResolvedValue([]) },
    dps: { findMany: jest.fn().mockResolvedValue(dps) },
  };
  const trends = {
    getSpendingTrendForBook: jest.fn().mockResolvedValue({
      monthsWithIncome: 3,
      averageMonthlyIncome: 90000,
      monthsWithExpense: 3,
      averageMonthly: 31000,
    }),
  };
  return new CashFlowService(
    prisma as unknown as PrismaService,
    trends as unknown as SpendingTrendsService,
  );
}

describe('Cash flow by month', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-06T12:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('projects the next three calendar months with money sent to savings', async () => {
    const service = setup([
      savingsTo(ucbTracker),
      {
        kind: RecurringKind.EXPENSE,
        transferToWallet: null,
        amount: decimal('3000'),
        frequency: 'MONTHLY',
        nextDueDate: new Date('2026-12-10T06:00:00Z'),
      },
    ]);
    const months = await service.getMonths('user', { bookId: 'expense' });

    expect(months.map((month) => month.month)).toEqual([
      '2027-01',
      '2027-02',
      '2027-03',
    ]);
    for (const month of months) {
      expect(month).toMatchObject({
        income: 90000,
        spending: 31000,
        bills: 3000,
        toSavings: 13200,
        other: 0,
      });
      // Each month adds 90,000 − 31,000 − 3,000 − 13,200 = 42,800.
      expect(month.endBalance).toBeCloseTo(month.openingBalance + 42800, 2);
    }
    expect(months[1].openingBalance).toBe(months[0].endBalance);
    expect(months[2].openingBalance).toBe(months[1].endBalance);
  });

  it('ends each month at the balance the daily timeline shows for that day', async () => {
    const service = setup([savingsTo(ucbTracker)]);
    const [months, timeline] = await Promise.all([
      service.getMonths('user', { bookId: 'expense', months: 2 }),
      service.getTimeline('user', { bookId: 'expense', days: 90 }),
    ]);
    const balanceOn = (date: string) =>
      timeline.find((day) => day.date === date)?.balance;

    expect(months[0].openingBalance).toBe(balanceOn('2026-12-31'));
    expect(months[0].endBalance).toBe(balanceOn('2027-01-31'));
    expect(months[1].endBalance).toBe(balanceOn('2027-02-28'));
  });

  it('counts a transfer to an ordinary book as other, not savings', async () => {
    const service = setup([
      savingsTo({ bookId: 'trip', book: { type: BookType.OPERATING } }),
    ]);
    const [january] = await service.getMonths('user', {
      bookId: 'expense',
      months: 1,
    });
    expect(january).toMatchObject({ toSavings: 0, other: -13200 });
  });

  it('leaves out a transfer between two wallets of the same book', async () => {
    const withTopUp = setup([
      savingsTo({ bookId: 'expense', book: { type: BookType.OPERATING } }),
    ]);
    const without = setup([]);
    const [january] = await withTopUp.getMonths('user', {
      bookId: 'expense',
      months: 1,
    });
    const [plain] = await without.getMonths('user', {
      bookId: 'expense',
      months: 1,
    });
    expect(january).toEqual(plain);
  });

  it('shows a yearly bill only in the month it is due', async () => {
    const service = setup([
      {
        kind: RecurringKind.EXPENSE,
        transferToWallet: null,
        amount: decimal('79200'),
        frequency: 'YEARLY',
        nextDueDate: new Date('2027-02-15T06:00:00Z'),
      },
    ]);
    const months = await service.getMonths('user', { bookId: 'expense' });
    expect(months.map((month) => month.bills)).toEqual([0, 79200, 0]);
    // February: 90,000 in, 31,000 day-to-day and the 79,200 premium out.
    expect(months[1].endBalance).toBeCloseTo(
      months[1].openingBalance + 90000 - 31000 - 79200,
      2,
    );
    expect(months[1].lowestBalance).toBeLessThanOrEqual(months[1].endBalance);
  });

  it('counts DPS installments as savings', async () => {
    const service = setup(
      [],
      [
        {
          id: 'dps',
          bookId: 'expense',
          installmentAmount: decimal('5000'),
          tenureMonths: 60,
          startDate: new Date('2026-01-10'),
          maturityAmount: null,
          interestRate: null,
          status: 'ACTIVE',
          installments: Array.from({ length: 12 }, (_, index) => ({
            installmentNo: index + 1,
            amount: decimal('5000'),
            fineAmount: null,
          })),
        },
      ],
    );
    const [january] = await service.getMonths('user', {
      bookId: 'expense',
      months: 1,
    });
    expect(january.toSavings).toBe(5000);
  });
});
