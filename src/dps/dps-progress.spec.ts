import { Dps, DpsInstallment, DpsStatus, Prisma } from '@prisma/client';
import {
  dpsProgress,
  estimateMaturity,
  installmentDueDate,
  maturityDate,
  postingTime,
  serializeDps,
} from './dps-progress';

const decimal = (value: string) => new Prisma.Decimal(value);
const base: Dps & { installments: DpsInstallment[] } = {
  id: 'dps',
  bookId: 'book',
  bankName: 'City Bank',
  accountLabel: null,
  installmentAmount: decimal('5000.00'),
  tenureMonths: 12,
  startDate: new Date('2026-01-31'),
  interestRate: null,
  maturityAmount: null,
  status: DpsStatus.ACTIVE,
  closedDate: null,
  payoutAmount: null,
  notes: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  installments: [],
};
const installment = (n: number, fine?: string): DpsInstallment => ({
  id: `i${n}`,
  dpsId: 'dps',
  installmentNo: n,
  amount: decimal('5000.00'),
  fineAmount: fine ? decimal(fine) : null,
  date: new Date('2026-02-01'),
  notes: null,
  transactionId: `t${n}`,
  createdAt: new Date('2026-02-01'),
});

describe('dps progress', () => {
  it('clamps due dates to the month end without drifting', () => {
    expect(installmentDueDate(base.startDate, 1)).toBe('2026-01-31');
    expect(installmentDueDate(base.startDate, 2)).toBe('2026-02-28');
    expect(installmentDueDate(base.startDate, 3)).toBe('2026-03-31');
    expect(maturityDate(base.startDate, 12)).toBe('2027-01-31');
  });

  it('treats the due day as due today, and earlier unpaid ones as missed', () => {
    const dps = { ...base, installments: [installment(1)] };
    expect(dpsProgress(dps, '2026-02-28')).toMatchObject({
      nextInstallmentNo: 2,
      nextDueDate: '2026-02-28',
      isDueToday: true,
      isDueSoon: true,
      isOverdue: false,
      missedCount: 0,
    });
    expect(dpsProgress(dps, '2026-04-01')).toMatchObject({
      isOverdue: true,
      missedCount: 2,
      daysUntilDue: -32,
    });
  });

  it('counts deposits without fines and stops once every installment is paid', () => {
    const progress = dpsProgress(
      {
        ...base,
        tenureMonths: 2,
        installments: [installment(1, '50.00'), installment(2)],
      },
      '2027-06-01',
    );
    expect(progress.totalDeposited.toFixed(2)).toBe('10000.00');
    expect(progress.totalFines.toFixed(2)).toBe('50.00');
    expect(progress).toMatchObject({
      nextDueDate: null,
      isOverdue: false,
      progressPct: 100,
      remainingInstallments: 0,
    });
  });

  it('never reports a closed DPS as due or overdue', () => {
    expect(
      dpsProgress({ ...base, status: DpsStatus.ENCASHED }, '2026-12-01'),
    ).toMatchObject({ nextDueDate: null, isOverdue: false, missedCount: 0 });
  });

  it('estimates maturity only without a quoted amount', () => {
    // Matches City Bank's quoted maturity of 62,647 for this DPS.
    expect(estimateMaturity(decimal('5000'), 12, decimal('8')).toFixed(2)).toBe(
      '62646.63',
    );
    expect(
      estimateMaturity(decimal('1000'), 12, decimal('12')).toFixed(2),
    ).toBe('12801.07');
    expect(
      estimateMaturity(decimal('5000'), 60, decimal('8.5')).toFixed(2),
    ).toBe('374247.37');
    expect(estimateMaturity(decimal('5000'), 12, decimal('0')).toFixed(2)).toBe(
      '60000.00',
    );
    const withRate = { ...base, interestRate: decimal('12') };
    expect(dpsProgress(withRate).expectedMaturityAmount?.toFixed(2)).toBe(
      estimateMaturity(decimal('5000'), 12, decimal('12')).toFixed(2),
    );
    const quoted = dpsProgress({
      ...withRate,
      maturityAmount: decimal('64000'),
    });
    expect(quoted.estimatedMaturityAmount).toBeNull();
    expect(quoted.expectedMaturityAmount?.toFixed(2)).toBe('64000.00');
  });

  it('serializes date-only fields as calendar dates, newest installment first', () => {
    const body = serializeDps(
      { ...base, installments: [installment(1), installment(2)] },
      { today: '2026-03-01' },
    );
    expect(body.startDate).toBe('2026-01-31');
    expect(body.installments.map((item) => item.installmentNo)).toEqual([2, 1]);
    expect(body.installments[0].date).toBe('2026-02-01');
    const listed = serializeDps(
      { ...base, installments: [installment(1)] },
      { withInstallments: false, today: '2026-03-01' },
    );
    expect(listed.installments).toEqual([]);
    expect(listed.paidCount).toBe(1);
  });

  it('posts today’s payments at the current time and earlier ones at Dhaka noon', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-16T09:30:00Z'));
    expect(postingTime('2026-11-16', '2026-11-16').toISOString()).toBe(
      '2026-11-16T09:30:00.000Z',
    );
    expect(postingTime('2026-11-10', '2026-11-16').toISOString()).toBe(
      '2026-11-10T06:00:00.000Z',
    );
    jest.useRealTimers();
  });
});
