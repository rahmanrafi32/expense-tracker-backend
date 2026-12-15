import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { InsightsService } from './insights.service';

const sums = (income: string, expense: string) => [
  { type: 'INCOME', _sum: { amount: new Prisma.Decimal(income) } },
  { type: 'EXPENSE', _sum: { amount: new Prisma.Decimal(expense) } },
];

describe('DPS reporting', () => {
  it('moves the balance with DPS cash but keeps it out of income, spending, and savings', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValueOnce(sums('500', '200'))
      .mockResolvedValueOnce(sums('1000', '100'))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(sums('80', '40'));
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
      dpsCashIn: 80,
      dpsCashOut: 40,
      availableCash: 1480,
      closingBalance: 1240,
    });
    const calls = groupBy.mock.calls as unknown as [
      { where: Prisma.TransactionWhereInput },
    ][];
    expect(calls[0][0].where.dpsId).toBeNull();
    expect(calls[3][0].where.dpsId).toEqual({ not: null });
  });
});
