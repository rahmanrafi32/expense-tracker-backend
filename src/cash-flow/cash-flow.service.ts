import { loanProgress } from '../loans/loans.service';
import { dpsProgress, installmentDueDate } from '../dps/dps-progress';
import { premiumDueDate, premiumProgress } from '../premiums/premium-progress';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  BookType,
  Prisma,
  RecurringKind,
  TransactionType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import {
  GetCashFlowDto,
  CashFlowDayDto,
  GetCashFlowMonthsDto,
  CashFlowMonthDto,
} from './dto/cash-flow-query.dto';
import dayjs, { Dayjs } from 'dayjs';
import { netOfTypeTotals, signedAmount } from '../utils/transaction-sign';
import { EXPENSE_FREQUENCY_MONTHS } from '../recurring-expense/constants/expense-frequency.constants';
import { FlowCalendar, FlowKind, emptyFlows, Flows } from './flow-calendar';

/** One projected day: the balance at its end and what moved that day. */
type ProjectedDay = { date: Dayjs; balance: Prisma.Decimal; flows: Flows };

type Projection = {
  today: Dayjs;
  /** The balance at the end of today, from everything recorded so far. */
  startBalance: Prisma.Decimal;
  /** From tomorrow to the end date. */
  days: ProjectedDay[];
};

/** A response amount, rounded to 2 places. */
function toAmount(value: Prisma.Decimal): number {
  return value.toDecimalPlaces(2).toNumber();
}

/** Money going out (a negative flow) as a positive amount; nothing is 0, never −0. */
function outgoing(flow: Prisma.Decimal): number {
  return toAmount(new Prisma.Decimal(0).minus(flow));
}

@Injectable()
export class CashFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly spendingTrendsService: SpendingTrendsService,
  ) {}

  /** The projected balance at the end of each day, from today. */
  async getTimeline(
    userId: string,
    dto: GetCashFlowDto,
  ): Promise<CashFlowDayDto[]> {
    const today = dayjs().startOf('day');
    const projection = await this.project(
      userId,
      dto.bookId,
      today.add(dto.days || 90, 'day'),
    );

    return [
      {
        date: projection.today.format('YYYY-MM-DD'),
        balance: toAmount(projection.startBalance),
        isShortfall: projection.startBalance.isNegative(),
      },
      ...projection.days.map((day) => ({
        date: day.date.format('YYYY-MM-DD'),
        balance: toAmount(day.balance),
        isShortfall: day.balance.isNegative(),
      })),
    ];
  }

  /**
   * The rest of this month (`partial`, from tomorrow), then the next `months` calendar months,
   * each with what is expected to come in and go out, by kind, and the balance at its end.
   * Built from the same projection as the timeline, so the two agree.
   */
  async getMonths(
    userId: string,
    dto: GetCashFlowMonthsDto,
  ): Promise<CashFlowMonthDto[]> {
    const months = dto.months ?? 3;
    const thisMonth = dayjs().startOf('month');
    const lastDay = thisMonth
      .add(months, 'month')
      .endOf('month')
      .startOf('day');
    const projection = await this.project(userId, dto.bookId, lastDay);

    // The projection starts tomorrow: the current month is its rest (none on its last day).
    const result: CashFlowMonthDto[] = [];
    let current:
      | {
          month: Dayjs;
          openingBalance: Prisma.Decimal;
          flows: Flows;
          closing: Prisma.Decimal;
        }
      | undefined;
    const finish = () => {
      if (!current) return;
      result.push({
        month: current.month.format('YYYY-MM'),
        openingBalance: toAmount(current.openingBalance),
        income: toAmount(current.flows.income),
        // Money going out is reported as a positive amount.
        spending: outgoing(current.flows.spending),
        bills: outgoing(current.flows.bills),
        toSavings: outgoing(current.flows.toSavings),
        other: toAmount(current.flows.other),
        endBalance: toAmount(current.closing),
        partial: current.month.isSame(thisMonth, 'month'),
      });
    };

    for (const day of projection.days) {
      if (!current || !day.date.isSame(current.month, 'month')) {
        finish();
        current = {
          month: day.date.startOf('month'),
          openingBalance: current?.closing ?? projection.startBalance,
          flows: emptyFlows(),
          closing: day.balance,
        };
      }
      for (const kind of Object.keys(day.flows) as FlowKind[])
        current.flows[kind] = current.flows[kind].plus(day.flows[kind]);
      current.closing = day.balance;
    }
    finish();
    return result;
  }

  /**
   * Projects the book's balance day by day, from tomorrow to `endDate`. Each day adds:
   * - **income:** planned income rows, or else the average monthly income (the book's monthly
   *   income when there is no history) on the usual payday (the 1st when it isn't known). This
   *   month gets only what hasn't arrived yet, and only while payday is still ahead;
   * - **spending:** planned expense rows and the average day-to-day spending, spread over the
   *   days of each month (the book's expected monthly expenses when there is no history);
   * - **bills:** recurring bills on their due dates (an overdue one, still owed, on the first
   *   day), and standalone sinking funds' targets on their deadlines. Money saved in a fund
   *   stays in the balance, so the whole target goes out then. A bill's own fund isn't counted:
   *   it is the same money as the bill;
   * - **to savings:** recurring transfers to a savings (ESCROW) book, and DPS installments;
   * - **other:** loans, DPS payouts, planned transfers, recurring transfers to other books.
   *
   * A recurring transfer between two wallets of this book doesn't change its balance, so it is
   * left out.
   */
  private async project(
    userId: string,
    bookId: string,
    endDate: Dayjs,
  ): Promise<Projection> {
    const today = dayjs().startOf('day');
    const projectionStartDate = today.add(1, 'day');

    const book = await this.prisma.book.findFirst({
      where: { id: bookId, userId },
      select: {
        monthlyIncome: true,
        expectedMonthlyExpenses: true,
      },
    });

    if (!book) throw new NotFoundException('Book not found');

    const [
      spendingTrend,
      balanceTotals,
      futureTransactions,
      recurringBills,
      sinkingFunds,
      loans,
      dpsAccounts,
      premiums,
      incomeSoFar,
    ] = await Promise.all([
      this.spendingTrendsService.getSpendingTrendForBook(bookId),
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: {
          bookId,
          date: { lte: today.endOf('day').toDate() },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.findMany({
        where: {
          bookId,
          date: {
            gte: projectionStartDate.toDate(),
            lte: endDate.endOf('day').toDate(),
          },
        },
        select: {
          type: true,
          amount: true,
          date: true,
          loanId: true,
          dpsId: true,
          premiumPayoutId: true,
        },
      }),
      // An ended bill (its premium is paid up) is never due again.
      this.prisma.reccuringExpenses.findMany({
        where: {
          bookId,
          endedAt: null,
          nextDueDate: { lte: endDate.endOf('day').toDate() },
        },
        include: {
          transferToWallet: {
            select: { bookId: true, book: { select: { type: true } } },
          },
          premium: {
            select: {
              totalPremiums: true,
              openingPaidCount: true,
              _count: { select: { payments: true } },
            },
          },
        },
      }),
      this.prisma.sinkingFund.findMany({
        where: {
          bookId,
          recurringExpenseId: null,
          deadline: {
            gte: projectionStartDate.toDate(),
            lte: endDate.endOf('day').toDate(),
          },
        },
        select: { targetAmount: true, deadline: true },
      }),
      this.prisma.loan.findMany({
        where: {
          bookId,
          expectedPayoffDate: { lte: endDate.endOf('day').toDate() },
        },
        include: { repayments: true },
      }),
      this.prisma.dps.findMany({
        where: { bookId, status: 'ACTIVE' },
        include: { installments: true },
      }),
      this.prisma.premium.findMany({
        where: { bookId, status: 'ACTIVE' },
        include: { payments: true },
      }),
      // Ordinary income received so far this month (as the averages count it).
      this.prisma.transaction.aggregate({
        where: {
          bookId,
          type: TransactionType.INCOME,
          loanId: null,
          dpsId: null,
          premiumPayoutId: null,
          emergencyFundId: null,
          date: {
            gte: today.startOf('month').toDate(),
            lte: today.endOf('day').toDate(),
          },
        },
        _sum: { amount: true },
      }),
    ]);

    // Transfers and opening balances move the book's cash, so they count here too.
    const startBalance = netOfTypeTotals(balanceTotals);
    const calendar = new FlowCalendar();

    const incomeMonthsWithPlans = new Set<string>();
    for (const transaction of futureTransactions) {
      const transactionDate = dayjs(transaction.date).startOf('day');
      calendar.add(
        transactionDate,
        plannedRowKind(transaction),
        signedAmount(transaction.type, transaction.amount),
      );
      if (
        transaction.type === TransactionType.INCOME &&
        !transaction.loanId &&
        !transaction.dpsId &&
        !transaction.premiumPayoutId
      ) {
        incomeMonthsWithPlans.add(transactionDate.format('YYYY-MM'));
      }
    }

    for (const loan of loans.map(loanProgress)) {
      if (loan.outstandingAmount.lte(0)) continue;
      const dueDay = dayjs(loan.expectedPayoffDate.toISOString().slice(0, 10));
      const eventDate = dueDay.isBefore(projectionStartDate, 'day')
        ? projectionStartDate
        : dueDay;
      calendar.add(
        eventDate,
        'other',
        loan.direction === 'LENT'
          ? loan.outstandingAmount
          : loan.outstandingAmount.negated(),
      );
    }

    // Remaining DPS installments go out on their due dates (missed ones on the first projection
    // day), and the expected payout comes back on the maturity date.
    for (const dps of dpsAccounts) {
      const progress = dpsProgress(dps);
      for (let n = progress.paidCount + 1; n <= dps.tenureMonths; n += 1) {
        const dueDay = dayjs(installmentDueDate(dps.startDate, n));
        if (dueDay.isAfter(endDate, 'day')) break;
        calendar.add(
          dueDay.isBefore(projectionStartDate, 'day')
            ? projectionStartDate
            : dueDay,
          'toSavings',
          dps.installmentAmount.negated(),
        );
      }
      const maturityDay = dayjs(progress.maturityDate);
      if (
        progress.expectedMaturityAmount &&
        !maturityDay.isAfter(endDate, 'day')
      )
        calendar.add(
          maturityDay.isBefore(projectionStartDate, 'day')
            ? projectionStartDate
            : maturityDay,
          'other',
          progress.expectedMaturityAmount,
        );
    }

    // A premium paid by a bill goes out with the bill (below). One without a bill goes out on its
    // own due dates (missed ones on the first projection day). The expected payout comes back on
    // the maturity date, like a DPS.
    for (const premium of premiums) {
      const progress = premiumProgress(premium);
      if (!premium.recurringExpenseId && progress.nextPremiumNo)
        for (
          let n = progress.nextPremiumNo;
          n <= premium.totalPremiums;
          n += 1
        ) {
          const dueDay = dayjs(
            premiumDueDate(premium.firstDueDate, premium.frequency, n),
          );
          if (dueDay.isAfter(endDate, 'day')) break;
          calendar.add(
            dueDay.isBefore(projectionStartDate, 'day')
              ? projectionStartDate
              : dueDay,
            'bills',
            new Prisma.Decimal(premium.amount).negated(),
          );
        }
      if (!premium.maturityAmount || !progress.maturityDate) continue;
      const maturityDay = dayjs(progress.maturityDate);
      if (!maturityDay.isAfter(endDate, 'day'))
        calendar.add(
          maturityDay.isBefore(projectionStartDate, 'day')
            ? projectionStartDate
            : maturityDay,
          'other',
          new Prisma.Decimal(premium.maturityAmount),
        );
    }

    const incomeProjection =
      spendingTrend.monthsWithIncome > 0
        ? new Prisma.Decimal(spendingTrend.averageMonthlyIncome)
        : new Prisma.Decimal(book.monthlyIncome);
    const payday = spendingTrend.typicalIncomeDay ?? null;
    const paydayIn = (month: Dayjs) =>
      month.date(Math.min(payday ?? 1, month.daysInMonth()));
    for (
      let month = today.startOf('month');
      !month.isAfter(endDate, 'month');
      month = month.add(1, 'month')
    ) {
      if (incomeMonthsWithPlans.has(month.format('YYYY-MM'))) continue;
      const day = paydayIn(month);
      if (!month.isSame(today, 'month')) {
        calendar.add(day, 'income', incomeProjection);
        continue;
      }
      // This month: once payday has passed its income is in the balance already (or isn't
      // coming); before it, expect the rest of the usual income on payday.
      if (payday === null || !day.isAfter(today, 'day')) continue;
      const stillToCome = incomeProjection.minus(
        incomeSoFar._sum.amount ?? new Prisma.Decimal(0),
      );
      if (stillToCome.gt(0)) calendar.add(day, 'income', stillToCome);
    }

    for (const bill of recurringBills) {
      const kind = recurringKind(bookId, bill);
      if (!kind) continue;
      let billDueDate = dayjs(bill.nextDueDate).startOf('day');
      const frequencyMonths = EXPENSE_FREQUENCY_MONTHS[bill.frequency];
      // A premium's bill stops after the policy's last premium.
      let paymentsLeft = bill.premium
        ? bill.premium.totalPremiums -
          bill.premium.openingPaidCount -
          bill.premium._count.payments
        : Infinity;

      // Due today or earlier and not paid: still owed, so it goes out on the first day.
      if (billDueDate.isBefore(projectionStartDate, 'day')) {
        if (paymentsLeft > 0) {
          calendar.add(
            projectionStartDate,
            kind,
            new Prisma.Decimal(bill.amount).negated(),
          );
          paymentsLeft -= 1;
        }
        while (billDueDate.isBefore(projectionStartDate, 'day'))
          billDueDate = billDueDate.add(frequencyMonths, 'month');
      }

      while (
        paymentsLeft > 0 &&
        (billDueDate.isBefore(endDate, 'day') ||
          billDueDate.isSame(endDate, 'day'))
      ) {
        calendar.add(
          billDueDate,
          kind,
          new Prisma.Decimal(bill.amount).negated(),
        );
        paymentsLeft -= 1;
        billDueDate = billDueDate.add(frequencyMonths, 'month');
      }
    }

    for (const fund of sinkingFunds) {
      calendar.add(
        dayjs(fund.deadline).startOf('day'),
        'bills',
        new Prisma.Decimal(fund.targetAmount).negated(),
      );
    }

    const effectiveMonthlyExpense =
      spendingTrend.monthsWithExpense > 0
        ? new Prisma.Decimal(spendingTrend.averageMonthly)
        : new Prisma.Decimal(book.expectedMonthlyExpenses);

    const days: ProjectedDay[] = [];
    let balance = startBalance;
    let currentDate = projectionStartDate;
    while (
      currentDate.isBefore(endDate, 'day') ||
      currentDate.isSame(endDate, 'day')
    ) {
      const flows = calendar.flowsOn(currentDate);
      const dailyBurnRate = effectiveMonthlyExpense.div(
        currentDate.daysInMonth(),
      );
      balance = balance.plus(calendar.netOn(currentDate)).minus(dailyBurnRate);
      flows.spending = flows.spending.minus(dailyBurnRate);
      days.push({ date: currentDate, balance, flows });
      currentDate = currentDate.add(1, 'day');
    }

    return { today, startBalance, days };
  }
}

/** Where a planned (future-dated) row counts. */
function plannedRowKind(row: {
  type: TransactionType;
  loanId: string | null;
  dpsId: string | null;
  premiumPayoutId: string | null;
}): FlowKind {
  if (row.loanId || row.premiumPayoutId) return 'other';
  if (row.dpsId)
    return row.type === TransactionType.EXPENSE ? 'toSavings' : 'other';
  if (row.type === TransactionType.INCOME) return 'income';
  if (row.type === TransactionType.EXPENSE) return 'spending';
  return 'other';
}

/**
 * Where a recurring payment counts: a bill is a bill; a transfer to a savings (ESCROW) book is
 * savings; a transfer to another book, or whose target was deleted, is other. A transfer between
 * two wallets of this book changes nothing (null).
 */
function recurringKind(
  bookId: string,
  payment: {
    kind: RecurringKind;
    transferToWallet: { bookId: string; book: { type: BookType } } | null;
  },
): FlowKind | null {
  if (payment.kind !== RecurringKind.TRANSFER) return 'bills';
  const target = payment.transferToWallet;
  if (target?.bookId === bookId) return null;
  return target?.book.type === BookType.ESCROW ? 'toSavings' : 'other';
}
