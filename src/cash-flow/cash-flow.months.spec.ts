import { BookType, Prisma, RecurringKind } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { CashFlowService } from './cash-flow.service';
import { CashFlowMonthDto } from './dto/cash-flow-query.dto';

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
      // No income recorded so far this month.
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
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

/** The projected month `month` (YYYY-MM). */
const monthOf = (months: CashFlowMonthDto[], month: string) => {
  const found = months.find((item) => item.month === month);
  if (!found) throw new Error(`${month} is not in the projection`);
  return found;
};

describe('Cash flow by month', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-06T12:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('projects the rest of this month, then three calendar months with money sent to savings', async () => {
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

    expect(months.map((month) => [month.month, month.partial])).toEqual([
      ['2026-12', true],
      ['2027-01', false],
      ['2027-02', false],
      ['2027-03', false],
    ]);
    // December starts from today's balance and holds the ৳3,000 bill due on the 10th.
    expect(months[0]).toMatchObject({ openingBalance: 50000, bills: 3000 });
    for (const month of months.slice(1)) {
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
    for (let index = 1; index < months.length; index += 1)
      expect(months[index].openingBalance).toBe(months[index - 1].endBalance);
    expect(months.every((month) => month.shortfallDate === null)).toBe(true);
  });

  it('ends each month at the balance the daily timeline shows for that day', async () => {
    const service = setup([savingsTo(ucbTracker)]);
    const [months, timeline] = await Promise.all([
      service.getMonths('user', { bookId: 'expense', months: 2 }),
      service.getTimeline('user', { bookId: 'expense', days: 90 }),
    ]);
    const balanceOn = (date: string) =>
      timeline.find((day) => day.date === date)?.balance;

    expect(months[0].openingBalance).toBe(balanceOn('2026-12-06'));
    expect(months[0].endBalance).toBe(balanceOn('2026-12-31'));
    expect(months[1].endBalance).toBe(balanceOn('2027-01-31'));
    expect(months[2].endBalance).toBe(balanceOn('2027-02-28'));
  });

  it('counts a transfer to an ordinary book as other, not savings', async () => {
    const service = setup([
      savingsTo({ bookId: 'trip', book: { type: BookType.OPERATING } }),
    ]);
    const january = monthOf(
      await service.getMonths('user', { bookId: 'expense', months: 1 }),
      '2027-01',
    );
    expect(january).toMatchObject({ toSavings: 0, other: -13200 });
  });

  it('leaves out a transfer between two wallets of the same book', async () => {
    const withTopUp = setup([
      savingsTo({ bookId: 'expense', book: { type: BookType.OPERATING } }),
    ]);
    const without = setup([]);
    const [withMonths, withoutMonths] = await Promise.all([
      withTopUp.getMonths('user', { bookId: 'expense', months: 1 }),
      without.getMonths('user', { bookId: 'expense', months: 1 }),
    ]);
    expect(withMonths).toEqual(withoutMonths);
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
    expect(months.map((month) => month.bills)).toEqual([0, 0, 79200, 0]);
    // February: 90,000 in, 31,000 day-to-day and the 79,200 premium out.
    const february = monthOf(months, '2027-02');
    expect(february.endBalance).toBeCloseTo(
      february.openingBalance + 90000 - 31000 - 79200,
      2,
    );
    expect(february.lowestBalance).toBeLessThanOrEqual(february.endBalance);
  });

  it('names the first day the balance goes below zero', async () => {
    const service = setup([
      {
        kind: RecurringKind.EXPENSE,
        transferToWallet: null,
        amount: decimal('400000'),
        frequency: 'YEARLY',
        nextDueDate: new Date('2027-02-15T06:00:00Z'),
      },
    ]);
    const months = await service.getMonths('user', { bookId: 'expense' });
    expect(months.map((month) => month.shortfallDate)).toEqual([
      null,
      null,
      '2027-02-15',
      // Still below zero, from its first day.
      '2027-03-01',
    ]);
    expect(monthOf(months, '2027-02').lowestBalance).toBeLessThan(0);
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
    const january = monthOf(
      await service.getMonths('user', { bookId: 'expense', months: 1 }),
      '2027-01',
    );
    expect(january.toSavings).toBe(5000);
  });
});
