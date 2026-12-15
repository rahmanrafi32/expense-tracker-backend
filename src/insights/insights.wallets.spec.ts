import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { InsightsService } from './insights.service';

const sum = (type: string, amount: string) => ({
  type,
  _sum: { amount: new Prisma.Decimal(amount) },
});

describe('Insights with transfers and opening balances', () => {
  it('moves the balances with transfers and opening balances but keeps them out of income and spending', async () => {
    const groupBy = jest
      .fn()
      // This month, outside loans and DPS. A 300 same-book transfer adds 300 in and 300 out.
      .mockResolvedValueOnce([
        sum('INCOME', '500'),
        sum('EXPENSE', '200'),
        sum('TRANSFER_IN', '300'),
        sum('TRANSFER_OUT', '450'),
        sum('OPENING_BALANCE', '200'),
      ])
      // Before this month.
      .mockResolvedValueOnce([
        sum('INCOME', '1000'),
        sum('EXPENSE', '100'),
        sum('OPENING_BALANCE', '50'),
        sum('TRANSFER_OUT', '20'),
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const prisma = {
      book: { findFirst: jest.fn().mockResolvedValue({ id: 'book' }) },
      transaction: {
        groupBy,
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      },
    };
    const service = new InsightsService(prisma as unknown as PrismaService);
    const result = await service.getMonthlyOverview('user', {
      bookId: 'book',
      month: 11,
      year: 2026,
    });

    expect(result).toMatchObject({
      totalIncome: 500,
      totalExpense: 200,
      netSavings: 300,
      savingsRate: 60,
      // 1000 − 100 + 50 − 20
      openingBalance: 930,
      // 930 + 500 + 300 + 200
      availableCash: 1930,
      // 1930 − 200 − 450
      closingBalance: 1280,
      cashShortfall: 0,
    });
  });

  it('keeps the savings rate rounding of negative rates', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValueOnce([sum('INCOME', '8'), sum('EXPENSE', '8.01')])
      .mockResolvedValue([]);
    const prisma = {
      book: { findFirst: jest.fn().mockResolvedValue({ id: 'book' }) },
      transaction: {
        groupBy,
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      },
    };
    const service = new InsightsService(prisma as unknown as PrismaService);
    const result = await service.getMonthlyOverview('user', {
      bookId: 'book',
      month: 11,
      year: 2026,
    });

    // −0.125 rounds up to −0.12, as Math.round does.
    expect(result.savingsRate).toBe(-0.12);
    expect(result.closingBalance).toBe(-0.01);
    expect(result.cashShortfall).toBe(0.01);
  });

  it('leaves transfers and opening balances out of the yearly income and spending trend', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        type: 'INCOME',
        amount: new Prisma.Decimal('500'),
        date: new Date('2026-03-10T12:00:00Z'),
      },
      {
        type: 'EXPENSE',
        amount: new Prisma.Decimal('200'),
        date: new Date('2026-03-11T12:00:00Z'),
      },
      {
        type: 'TRANSFER_OUT',
        amount: new Prisma.Decimal('300'),
        date: new Date('2026-03-12T12:00:00Z'),
      },
    ]);
    const prisma = {
      book: { findFirst: jest.fn().mockResolvedValue({ id: 'book' }) },
      transaction: { findMany },
    };
    const service = new InsightsService(prisma as unknown as PrismaService);
    const result = await service.getYearlyTrend('user', {
      bookId: 'book',
      year: 2026,
    });

    expect(result[2]).toMatchObject({ income: 500, expense: 200, net: 300 });
    const [[{ where }]] = findMany.mock.calls as [
      [{ where: Prisma.TransactionWhereInput }],
    ];
    expect(where.type).toEqual({ in: ['INCOME', 'EXPENSE'] });
  });
});
