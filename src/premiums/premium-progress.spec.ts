import {
  ExpenseFrequency,
  PremiumPayment,
  PremiumPaymentSource,
  PremiumStatus,
  Prisma,
} from '@prisma/client';
import {
  PremiumWithPayments,
  premiumDueDate,
  premiumProgress,
  serializePremium,
  defaultGraceDays,
} from './premium-progress';

const decimal = (value: string) => new Prisma.Decimal(value);

const payment = (
  id: string,
  date: string,
  source: PremiumPaymentSource = PremiumPaymentSource.RECORDED,
): PremiumPayment => ({
  id,
  premiumId: 'premium',
  amount: decimal('12000'),
  date: new Date(`${date}T06:00:00Z`),
  source,
  transactionId: `row-${id}`,
  previousDueDate: null,
  previousCycleStartedAt: null,
  fundReleased: null,
  createdAt: new Date(`${date}T06:00:00Z`),
});

/** A yearly ৳12,000 policy of 10 premiums from 10 Mar 2021, maturing 10 Mar 2031. */
const premium = (
  overrides: Partial<PremiumWithPayments> = {},
): PremiumWithPayments => ({
  id: 'premium',
  bookId: 'book',
  name: 'MetLife',
  provider: null,
  policyNumber: null,
  amount: decimal('12000'),
  frequency: ExpenseFrequency.YEARLY,
  firstDueDate: new Date('2021-03-10'),
  totalPremiums: 10,
  maturityDate: new Date('2031-03-10'),
  maturityAmount: decimal('150000'),
  faceAmount: null,
  graceDays: 0,
  openingPaidCount: 0,
  openingPaidAmount: decimal('0'),
  categoryId: null,
  recurringExpenseId: null,
  status: PremiumStatus.ACTIVE,
  closedDate: null,
  payoutAmount: null,
  notes: null,
  payments: [],
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

describe('premiumDueDate', () => {
  it('steps by the frequency from the first due date', () => {
    const first = new Date('2026-01-15');
    expect(premiumDueDate(first, ExpenseFrequency.MONTHLY, 2)).toBe(
      '2026-02-15',
    );
    expect(premiumDueDate(first, ExpenseFrequency.QUARTERLY, 3)).toBe(
      '2026-07-15',
    );
    expect(premiumDueDate(first, ExpenseFrequency.HALF_YEARLY, 2)).toBe(
      '2026-07-15',
    );
    expect(premiumDueDate(first, ExpenseFrequency.YEARLY, 4)).toBe(
      '2029-01-15',
    );
  });

  it("clamps to the month's end without drifting", () => {
    const first = new Date('2026-01-31');
    expect(premiumDueDate(first, ExpenseFrequency.MONTHLY, 2)).toBe(
      '2026-02-28',
    );
    expect(premiumDueDate(first, ExpenseFrequency.MONTHLY, 3)).toBe(
      '2026-03-31',
    );
  });
});

describe('premiumProgress', () => {
  it('counts opening premiums first, then the ones recorded in the app', () => {
    const progress = premiumProgress(
      premium({
        openingPaidCount: 4,
        openingPaidAmount: decimal('46000'),
        payments: [payment('p5', '2025-03-09'), payment('p6', '2026-03-10')],
      }),
      '2026-12-15',
    );
    expect(progress).toMatchObject({
      paidCount: 6,
      pendingCount: 4,
      isPaidUp: false,
      nextPremiumNo: 7,
      nextDueDate: '2027-03-10',
      daysUntilDue: 85,
      isOverdue: false,
      missedCount: 0,
      lastDueDate: '2030-03-10',
      maturityDate: '2031-03-10',
      progressPct: 60,
    });
    expect(progress.totalPaid.toFixed(2)).toBe('70000.00');
    expect(progress.pendingAmount.toFixed(2)).toBe('48000.00');
    expect(progress.totalPayable.toFixed(2)).toBe('120000.00');
    expect(progress.monthlyEquivalent.toFixed(2)).toBe('1000.00');
  });

  it('keeps a premium due, not overdue, through its grace period', () => {
    // Due 7 Oct each year, with the insurer's 30 days of grace: paying on 16 Oct is in time.
    const policy = premium({
      firstDueDate: new Date('2025-10-07'),
      openingPaidCount: 1,
      graceDays: 30,
    });
    expect(premiumProgress(policy, '2026-10-16')).toMatchObject({
      nextDueDate: '2026-10-07',
      daysUntilDue: -9,
      graceEndsOn: '2026-11-06',
      isInGrace: true,
      isOverdue: false,
      missedCount: 0,
    });
    // The grace's last day still counts as in time; the day after, it is missed.
    expect(premiumProgress(policy, '2026-11-06')).toMatchObject({
      isInGrace: true,
      isOverdue: false,
    });
    expect(premiumProgress(policy, '2026-11-07')).toMatchObject({
      isInGrace: false,
      isOverdue: true,
      missedCount: 1,
    });
    // Before the due date it is simply upcoming.
    expect(premiumProgress(policy, '2026-10-01')).toMatchObject({
      isDueSoon: true,
      isInGrace: false,
    });
  });

  it('follows its recurring bill’s due date when one pays it', () => {
    // Quarterly from 1 Oct 2025, five paid; the user pays on the 16th, so the bill is due 16 Jan.
    const policy = premium({
      frequency: ExpenseFrequency.QUARTERLY,
      firstDueDate: new Date('2025-10-01'),
      totalPremiums: 64,
      openingPaidCount: 5,
      graceDays: 30,
    });
    const bill = {
      nextDueDate: new Date('2027-01-16T00:00:00Z'),
      endedAt: null,
    };
    expect(premiumProgress(policy, '2026-12-15')).toMatchObject({
      nextPremiumNo: 6,
      nextDueDate: '2027-01-01',
    });
    expect(premiumProgress(policy, '2026-12-15', bill)).toMatchObject({
      nextPremiumNo: 6,
      nextDueDate: '2027-01-16',
      daysUntilDue: 32,
      graceEndsOn: '2027-02-15',
      isOverdue: false,
    });
    // Missed premiums are counted from the bill's dates too: 16 Jan's grace ends 15 Feb, and
    // 16 Apr's on 16 May.
    expect(premiumProgress(policy, '2027-05-20', bill)).toMatchObject({
      isOverdue: true,
      missedCount: 2,
    });
    // An ended bill is no longer followed.
    expect(
      premiumProgress(policy, '2026-12-15', { ...bill, endedAt: new Date() }),
    ).toMatchObject({ nextDueDate: '2027-01-01' });
  });

  it('gives monthly premiums 15 days of grace and the rest 30 by default', () => {
    expect(defaultGraceDays(ExpenseFrequency.MONTHLY)).toBe(15);
    expect(defaultGraceDays(ExpenseFrequency.QUARTERLY)).toBe(30);
    expect(defaultGraceDays(ExpenseFrequency.YEARLY)).toBe(30);
  });

  it('flags premiums due before today as missed; the due day itself is due today', () => {
    const behind = premiumProgress(
      premium({ openingPaidCount: 4 }),
      '2026-12-15',
    );
    // Premiums 5 (2025) and 6 (2026) are past due.
    expect(behind).toMatchObject({
      nextDueDate: '2025-03-10',
      isOverdue: true,
      missedCount: 2,
    });

    const dueToday = premiumProgress(
      premium({ openingPaidCount: 5 }),
      '2026-03-10',
    );
    expect(dueToday).toMatchObject({
      isDueToday: true,
      isDueSoon: true,
      isOverdue: false,
      missedCount: 0,
    });
  });

  it('is paid up after the last premium and no longer due', () => {
    const progress = premiumProgress(
      premium({ openingPaidCount: 10 }),
      '2030-06-01',
    );
    expect(progress).toMatchObject({
      isPaidUp: true,
      pendingCount: 0,
      nextDueDate: null,
      nextPremiumNo: null,
      isOverdue: false,
      daysUntilMaturity: 282,
    });
  });

  it('has nothing due once it has paid out', () => {
    expect(
      premiumProgress(
        premium({ openingPaidCount: 3, status: PremiumStatus.SURRENDERED }),
        '2026-12-15',
      ),
    ).toMatchObject({
      nextDueDate: null,
      isOverdue: false,
      missedCount: 0,
      daysUntilMaturity: null,
    });
  });
});

describe('serializePremium', () => {
  it('numbers payments after the opening ones, newest first; only the latest recorded one reverses', () => {
    const serialized = serializePremium(
      premium({
        openingPaidCount: 2,
        payments: [
          payment('third', '2023-03-10', PremiumPaymentSource.IMPORTED),
          payment('fifth', '2025-03-10'),
          payment('fourth', '2024-03-10', PremiumPaymentSource.IMPORTED),
        ],
      }),
      { today: '2026-12-15' },
    );
    expect(
      serialized.payments.map(({ id, premiumNo, reversible }) => ({
        id,
        premiumNo,
        reversible,
      })),
    ).toEqual([
      { id: 'fifth', premiumNo: 5, reversible: true },
      { id: 'fourth', premiumNo: 4, reversible: false },
      { id: 'third', premiumNo: 3, reversible: false },
    ]);
    expect(serialized.firstDueDate).toBe('2021-03-10');
  });

  it('leaves the history out of lists', () => {
    expect(
      serializePremium(premium({ payments: [payment('a', '2021-03-10')] }), {
        withPayments: false,
        today: '2026-12-15',
      }),
    ).toMatchObject({ payments: [], paidCount: 1 });
  });
});
