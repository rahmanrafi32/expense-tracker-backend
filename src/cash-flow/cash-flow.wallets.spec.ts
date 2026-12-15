import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { CashFlowService } from './cash-flow.service';

const decimal = (value: string) => new Prisma.Decimal(value);

function setup(monthlyIncome = '0') {
  const prisma = {
    book: {
      findFirst: jest.fn().mockResolvedValue({
        monthlyIncome: decimal(monthlyIncome),
        expectedMonthlyExpenses: decimal('0'),
      }),
    },
    transaction: {
      // No income recorded so far this month.
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      groupBy: jest.fn().mockResolvedValue([
        { type: 'INCOME', _sum: { amount: decimal('1000') } },
        { type: 'EXPENSE', _sum: { amount: decimal('100') } },
        { type: 'OPENING_BALANCE', _sum: { amount: decimal('200') } },
        { type: 'TRANSFER_OUT', _sum: { amount: decimal('300') } },
        { type: 'TRANSFER_IN', _sum: { amount: decimal('50') } },
      ]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    reccuringExpenses: { findMany: jest.fn().mockResolvedValue([]) },
    sinkingFund: {
      fields: { targetAmount: 'targetAmount' },
      findMany: jest.fn().mockResolvedValue([]),
    },
    loan: { findMany: jest.fn().mockResolvedValue([]) },
    dps: { findMany: jest.fn().mockResolvedValue([]) },
    premium: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const trends = {
    getSpendingTrendForBook: jest
      .fn()
      .mockResolvedValue({ monthsWithIncome: 0, monthsWithExpense: 0 }),
  };
  return {
    prisma,
    service: new CashFlowService(
      prisma as unknown as PrismaService,
      trends as unknown as SpendingTrendsService,
    ),
  };
}

describe('Cash flow with transfers and opening balances', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-16T12:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('starts from a balance that includes transfers and opening balances', async () => {
    const { service } = setup();
    const result = await service.getTimeline('user', {
      bookId: 'book',
      days: 30,
    });

    // 1000 − 100 + 200 − 300 + 50
    expect(result[0].balance).toBe(850);
  });

  it('applies dated transfers in the direction they move cash', async () => {
    const { prisma, service } = setup();
    prisma.transaction.findMany.mockResolvedValueOnce([
      {
        type: 'TRANSFER_OUT',
        amount: decimal('100'),
        date: new Date('2026-11-20'),
        loanId: null,
        dpsId: null,
      },
      {
        type: 'TRANSFER_IN',
        amount: decimal('30'),
        date: new Date('2026-11-21'),
        loanId: null,
        dpsId: null,
      },
    ]);
    const result = await service.getTimeline('user', {
      bookId: 'book',
      days: 30,
    });

    expect(result.find((day) => day.date === '2026-11-20')?.balance).toBe(750);
    expect(result.find((day) => day.date === '2026-11-21')?.balance).toBe(780);
  });

  it('does not treat money transferred in as the month’s salary', async () => {
    const { prisma, service } = setup('500');
    prisma.transaction.findMany.mockResolvedValueOnce([
      {
        type: 'TRANSFER_IN',
        amount: decimal('100'),
        date: new Date('2026-12-02'),
        loanId: null,
        dpsId: null,
      },
    ]);
    const result = await service.getTimeline('user', {
      bookId: 'book',
      days: 30,
    });

    expect(result.find((day) => day.date === '2026-12-01')?.balance).toBe(1350);
    expect(result.find((day) => day.date === '2026-12-02')?.balance).toBe(1450);
  });
});
