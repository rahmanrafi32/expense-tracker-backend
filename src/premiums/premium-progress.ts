import {
  ExpenseFrequency,
  Premium,
  PremiumPayment,
  PremiumPaymentSource,
  PremiumStatus,
  Prisma,
} from '@prisma/client';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { EXPENSE_FREQUENCY_MONTHS } from '../recurring-expense/constants/expense-frequency.constants';
import { dateOnly, dpsToday } from '../dps/dps-progress';
import { localCalendarDay } from '../utils/date';

dayjs.extend(utc);

export type PremiumWithPayments = Premium & { payments: PremiumPayment[] };

/** Days before a due date during which a premium counts as "due soon", as for bills. */
export const PREMIUM_DUE_SOON_DAYS = 7;

/**
 * The usual grace period insurers give after a due date: 15 days for monthly premiums, 30 for the
 * rest. A new premium gets it unless the user sets another.
 */
export const defaultGraceDays = (frequency: ExpenseFrequency) =>
  frequency === ExpenseFrequency.MONTHLY ? 15 : 30;

/** A `YYYY-MM-DD` date some days later. */
const addDays = (day: string, days: number) =>
  dayjs.utc(day).add(days, 'day').format('YYYY-MM-DD');

/** Today's calendar date in the app time zone, as `YYYY-MM-DD`. */
export const premiumToday = dpsToday;

/**
 * Due date of premium `n` (1-based): the first due date plus n-1 periods, counted from the first
 * date each time and clamped to the month's end, so a Jan 31 start is due Feb 28, then Mar 31.
 */
export const premiumDueDate = (
  firstDueDate: Date,
  frequency: ExpenseFrequency,
  n: number,
) =>
  dayjs
    .utc(firstDueDate)
    .add((n - 1) * EXPENSE_FREQUENCY_MONTHS[frequency], 'month')
    .format('YYYY-MM-DD');

const daysBetween = (from: string, to: string) =>
  dayjs.utc(to).diff(dayjs.utc(from), 'day');

/** The linked bill's due date and end, which a premium paid through it follows. */
export type BillDue =
  { nextDueDate: Date; endedAt: Date | null } | null | undefined;

/** Sorts payments oldest first, the order they are numbered in. */
export const paymentOrder = (a: PremiumPayment, b: PremiumPayment) =>
  a.date.getTime() - b.date.getTime() ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);

/**
 * Derived, never-stored state of a premium, evaluated by calendar day in the app time zone.
 * Premiums paid before the app (`openingPaidCount`) count as the first ones. A premium is overdue
 * only once its grace period (`graceDays` after the due date) has ended; until then it is still
 * due (`isInGrace` once the due date has passed).
 *
 * Paid through a recurring bill, the premium is due when the bill is: the user may pay on another
 * day than the policy's (the 16th instead of the 1st), and the bill is what reminds them. Without
 * one it follows the policy's schedule.
 */
export function premiumProgress(
  premium: PremiumWithPayments,
  today = premiumToday(),
  bill?: BillDue,
) {
  const recordedTotal = premium.payments.reduce(
    (sum, payment) => sum.plus(payment.amount),
    new Prisma.Decimal(0),
  );
  const paidCount = premium.openingPaidCount + premium.payments.length;
  const totalPaid = new Prisma.Decimal(premium.openingPaidAmount).plus(
    recordedTotal,
  );
  const pendingCount = Math.max(0, premium.totalPremiums - paidCount);
  const isPaidUp = pendingCount === 0;
  const active = premium.status === PremiumStatus.ACTIVE;
  const hasNext = active && !isPaidUp;
  const billDue =
    hasNext && bill && !bill.endedAt
      ? localCalendarDay(bill.nextDueDate).format('YYYY-MM-DD')
      : null;
  // The due date of the k-th unpaid premium (k from 1).
  const unpaidDueDate = (k: number) =>
    billDue
      ? dayjs
          .utc(billDue)
          .add((k - 1) * EXPENSE_FREQUENCY_MONTHS[premium.frequency], 'month')
          .format('YYYY-MM-DD')
      : premiumDueDate(premium.firstDueDate, premium.frequency, paidCount + k);
  const nextDueDate = hasNext ? unpaidDueDate(1) : null;

  // Unpaid premiums whose grace ended before today are missed. The grace's last day itself
  // still counts as in time.
  let missedCount = 0;
  if (hasNext)
    while (
      missedCount < pendingCount &&
      addDays(unpaidDueDate(missedCount + 1), premium.graceDays) < today
    )
      missedCount += 1;
  const daysUntilDue = nextDueDate ? daysBetween(today, nextDueDate) : null;
  const graceEndsOn = nextDueDate
    ? addDays(nextDueDate, premium.graceDays)
    : null;
  const maturityDate = premium.maturityDate
    ? dateOnly(premium.maturityDate)
    : null;

  return {
    paidCount,
    totalPaid,
    pendingCount,
    pendingAmount: new Prisma.Decimal(premium.amount).times(pendingCount),
    totalPayable: new Prisma.Decimal(premium.amount).times(
      premium.totalPremiums,
    ),
    monthlyEquivalent: new Prisma.Decimal(premium.amount)
      .div(EXPENSE_FREQUENCY_MONTHS[premium.frequency])
      .toDecimalPlaces(2),
    progressPct:
      Math.round(
        (Math.min(paidCount, premium.totalPremiums) / premium.totalPremiums) *
          10000,
      ) / 100,
    isPaidUp,
    nextPremiumNo: hasNext ? paidCount + 1 : null,
    nextDueDate,
    daysUntilDue,
    isDueToday: daysUntilDue === 0,
    isDueSoon:
      daysUntilDue !== null &&
      daysUntilDue >= 0 &&
      daysUntilDue <= PREMIUM_DUE_SOON_DAYS,
    isOverdue: missedCount > 0,
    missedCount,
    // The last day the next premium is still accepted, and whether it is past due but within it.
    graceEndsOn,
    isInGrace:
      missedCount === 0 &&
      daysUntilDue !== null &&
      daysUntilDue < 0 &&
      graceEndsOn !== null &&
      graceEndsOn >= today,
    lastDueDate: premiumDueDate(
      premium.firstDueDate,
      premium.frequency,
      premium.totalPremiums,
    ),
    maturityDate,
    daysUntilMaturity:
      active && maturityDate ? daysBetween(today, maturityDate) : null,
  };
}

/** The bill a premium is paid by, as the detail shows it. */
export type PremiumBill = {
  id: string;
  name: string;
  kind: string;
  nextDueDate: Date;
  walletId: string | null;
  endedAt: Date | null;
  sinkingFund: {
    id: string;
    targetAmount: Prisma.Decimal;
    savedAmount: Prisma.Decimal;
  } | null;
} | null;

/**
 * The API shape of a premium: stored fields with date-only values as `YYYY-MM-DD`, plus progress.
 * Lists leave the payment history out (`payments: []`); the detail includes it, newest first,
 * each numbered after the premiums paid before the app.
 */
export function serializePremium(
  premium: PremiumWithPayments,
  {
    withPayments = true,
    today = premiumToday(),
    bill,
  }: { withPayments?: boolean; today?: string; bill?: PremiumBill } = {},
) {
  const { payments, ...rest } = premium;
  const ordered = [...payments].sort(paymentOrder);
  return {
    ...rest,
    firstDueDate: dateOnly(premium.firstDueDate),
    closedDate: premium.closedDate ? dateOnly(premium.closedDate) : null,
    ...premiumProgress(premium, today, bill),
    ...(bill !== undefined ? { bill } : {}),
    payments: withPayments
      ? ordered
          .map((payment, index) => ({
            id: payment.id,
            premiumNo: premium.openingPaidCount + index + 1,
            amount: payment.amount,
            date: payment.date,
            source: payment.source,
            transactionId: payment.transactionId,
            // Only the latest payment can be reversed, and only one recorded in the app.
            reversible:
              index === ordered.length - 1 &&
              payment.source === PremiumPaymentSource.RECORDED,
          }))
          .reverse()
      : [],
  };
}
