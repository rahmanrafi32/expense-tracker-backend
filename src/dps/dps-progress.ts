import { Dps, DpsInstallment, DpsStatus, Prisma } from '@prisma/client';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { APP_TIMEZONE } from '../utils/date';

dayjs.extend(utc);
dayjs.extend(timezone);

export type DpsWithInstallments = Dps & { installments: DpsInstallment[] };

/** Days before a due date during which an installment counts as "due soon". */
export const DPS_DUE_SOON_DAYS = 3;

/** Today's calendar date in the app time zone, as `YYYY-MM-DD`. */
export const dpsToday = () => dayjs().tz(APP_TIMEZONE).format('YYYY-MM-DD');

/**
 * When a DPS payment dated `day` (`YYYY-MM-DD`) is posted as a transaction. A payment made today
 * gets the current time, so it lists first among today's transactions; a back-dated one gets
 * local noon, so it stays on its calendar day in every report. (UTC midnight would show as
 * 6:00 AM in Dhaka and sort below the day's other transactions.)
 */
export function postingTime(day: string, today = dpsToday()) {
  return day === today
    ? new Date()
    : dayjs.tz(`${day}T12:00:00`, APP_TIMEZONE).toDate();
}

/** A `@db.Date` value (UTC midnight) as `YYYY-MM-DD`. */
export const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

/**
 * Due date of installment `n` (1-based): the start date plus n-1 months, clamped to the
 * month's end, so a Jan 31 start is due Feb 28, then Mar 31.
 */
export const installmentDueDate = (startDate: Date, n: number) =>
  dayjs
    .utc(startDate)
    .add(n - 1, 'month')
    .format('YYYY-MM-DD');

export const maturityDate = (startDate: Date, tenureMonths: number) =>
  dayjs.utc(startDate).add(tenureMonths, 'month').format('YYYY-MM-DD');

const daysBetween = (from: string, to: string) =>
  dayjs.utc(to).diff(dayjs.utc(from), 'day');

/**
 * DPS maturity estimate with quarterly compounding, the method City Bank's quoted figures match
 * (5,000 x 12 months at 8% = 62,647). Each installment, paid at the start of its month, grows
 * by (1 + rate/400) per quarter for the months it stays deposited:
 * M = sum over k = 0..n-1 of P * (1 + rate/400)^((n - k) / 3).
 * Banks differ and deduct tax, so this is only an estimate.
 */
export function estimateMaturity(
  installmentAmount: Prisma.Decimal,
  tenureMonths: number,
  annualRate: Prisma.Decimal,
) {
  const growth = annualRate.div(400).plus(1);
  let total = new Prisma.Decimal(0);
  for (let k = 0; k < tenureMonths; k += 1)
    total = total.plus(
      installmentAmount.times(
        growth.pow(new Prisma.Decimal(tenureMonths - k).div(3)),
      ),
    );
  return total.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** Derived, never-stored state of a DPS, evaluated by calendar day in the app time zone. */
export function dpsProgress(dps: DpsWithInstallments, today = dpsToday()) {
  const paidCount = dps.installments.length;
  const totalDeposited = dps.installments.reduce(
    (sum, installment) => sum.plus(installment.amount),
    new Prisma.Decimal(0),
  );
  const totalFines = dps.installments.reduce(
    (sum, installment) => sum.plus(installment.fineAmount ?? 0),
    new Prisma.Decimal(0),
  );
  const active = dps.status === DpsStatus.ACTIVE;
  const hasNext = active && paidCount < dps.tenureMonths;
  const nextInstallmentNo = hasNext ? paidCount + 1 : null;
  const nextDueDate = hasNext
    ? installmentDueDate(dps.startDate, paidCount + 1)
    : null;

  // Installments due before today that are not paid. The due day itself is "due today".
  let dueBeforeToday = 0;
  if (active)
    while (
      dueBeforeToday < dps.tenureMonths &&
      installmentDueDate(dps.startDate, dueBeforeToday + 1) < today
    )
      dueBeforeToday += 1;
  const missedCount = Math.max(0, dueBeforeToday - paidCount);
  const daysUntilDue = nextDueDate ? daysBetween(today, nextDueDate) : null;

  const estimatedMaturityAmount =
    dps.maturityAmount === null && dps.interestRate !== null
      ? estimateMaturity(
          dps.installmentAmount,
          dps.tenureMonths,
          dps.interestRate,
        )
      : null;

  return {
    paidCount,
    totalDeposited,
    totalFines,
    remainingInstallments: dps.tenureMonths - paidCount,
    nextInstallmentNo,
    nextDueDate,
    daysUntilDue,
    isDueToday: daysUntilDue === 0,
    isDueSoon:
      daysUntilDue !== null &&
      daysUntilDue >= 0 &&
      daysUntilDue <= DPS_DUE_SOON_DAYS,
    isOverdue: missedCount > 0,
    missedCount,
    maturityDate: maturityDate(dps.startDate, dps.tenureMonths),
    progressPct: Math.round((paidCount / dps.tenureMonths) * 10000) / 100,
    estimatedMaturityAmount,
    expectedMaturityAmount: dps.maturityAmount ?? estimatedMaturityAmount,
  };
}

/**
 * The API shape of a DPS: stored fields with date-only values as `YYYY-MM-DD`, plus progress.
 * Lists leave the installment history out (`installments: []`); the detail includes it, newest
 * first.
 */
export function serializeDps(
  dps: DpsWithInstallments,
  { withInstallments = true, today = dpsToday() } = {},
) {
  const { installments, ...rest } = dps;
  return {
    ...rest,
    startDate: dateOnly(dps.startDate),
    closedDate: dps.closedDate ? dateOnly(dps.closedDate) : null,
    ...dpsProgress(dps, today),
    installments: withInstallments
      ? [...installments]
          .sort((a, b) => b.installmentNo - a.installmentNo)
          .map((installment) => ({
            ...installment,
            date: dateOnly(installment.date),
          }))
      : [],
  };
}
