import { Dps, DpsInstallment, DpsStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { CashFlowService } from './cash-flow.service';

const decimal = (value: string) => new Prisma.Decimal(value);
const dps: Dps & { installments: DpsInstallment[] } = {
  id: 'dps',
  bookId: 'book',
  bankName: 'City Bank',
  accountLabel: null,
  installmentAmount: decimal('100'),
  tenureMonths: 2,
  startDate: new Date('2026-10-01'),
  interestRate: null,
  maturityAmount: decimal('250'),
  status: DpsStatus.ACTIVE,
  closedDate: null,
  payoutAmount: null,
  notes: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  installments: [
    {
      id: 'i1',
      dpsId: 'dps',
      installmentNo: 1,
      amount: decimal('100'),
      fineAmount: null,
      date: new Date('2026-10-01'),
      notes: null,
      transactionId: 't1',
      createdAt: new Date(),
    },
  ],
};

describe('Cash flow with DPS', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-16T12:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('projects missed installments on the next day and the payout at maturity', async () => {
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
        groupBy: jest.fn().mockResolvedValue([
          { type: 'INCOME', _sum: { amount: decimal('1000') } },
          { type: 'EXPENSE', _sum: { amount: decimal('100') } },
        ]),
        findMany: jest.fn().mockResolvedValue([]),
      },
      reccuringExpenses: { findMany: jest.fn().mockResolvedValue([]) },
      sinkingFund: {
        fields: { targetAmount: 'targetAmount' },
        findMany: jest.fn().mockResolvedValue([]),
      },
      loan: { findMany: jest.fn().mockResolvedValue([]) },
      dps: { findMany: jest.fn().mockResolvedValue([dps]) },
      premium: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const trends = {
      getSpendingTrendForBook: jest
        .fn()
        .mockResolvedValue({ monthsWithIncome: 0, monthsWithExpense: 0 }),
    };
    const service = new CashFlowService(
      prisma as unknown as PrismaService,
      trends as unknown as SpendingTrendsService,
    );
    const result = await service.getTimeline('user', {
      bookId: 'book',
      days: 30,
    });
    expect(result[0].balance).toBe(900);
    expect(result[1].balance).toBe(800);
    expect(result.find((day) => day.date === '2026-12-01')?.balance).toBe(1050);
    expect(result.at(-1)?.balance).toBe(1050);
  });
});
