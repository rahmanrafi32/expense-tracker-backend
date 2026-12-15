import { Injectable } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import dayjs from 'dayjs';
import { MonthlyInsightDto, YearlyInsightDto } from './dto/insights.dto';
import { netOfTypeTotals, typeTotal } from '../utils/transaction-sign';
import {
  groupMovedBetweenBooks,
  MovedBook,
  TRANSFER_LEG_SELECT,
} from './moved-between-books';
import { assertOwnsBook } from '../book/book-access';

/** A response amount: rounded to 2 places the way `Math.round(value * 100) / 100` did. */
function toAmount(value: Prisma.Decimal): number {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_CEIL).toNumber();
}

function movedResponse(moved: MovedBook[]) {
  return moved.map((book) => ({
    ...book,
    amount: toAmount(book.amount),
    forBills: toAmount(book.forBills),
  }));
}

@Injectable()
export class InsightsService {
  constructor(private readonly prisma: PrismaService) {}

  private getMonthDateRange(month: number, year: number) {
    const startDate = dayjs(`${year}-${month}-01`).startOf('month').toDate();
    const endDate = dayjs(`${year}-${month}-01`)
      .add(1, 'month')
      .startOf('month')
      .toDate();
    return { startDate, endDate };
  }

  async getMonthlyOverview(userId: string, dto: MonthlyInsightDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const [
      totals,
      openingTotals,
      loanTotals,
      dpsTotals,
      premiumPayouts,
      transferLegs,
    ] = await Promise.all([
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: {
          bookId: dto.bookId,
          loanId: null,
          dpsId: null,
          premiumPayoutId: null,
          date: { gte: startDate, lt: endDate },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: { bookId: dto.bookId, date: { lt: startDate } },
        _sum: { amount: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: {
          bookId: dto.bookId,
          loanId: { not: null },
          date: { gte: startDate, lt: endDate },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: {
          bookId: dto.bookId,
          dpsId: { not: null },
          date: { gte: startDate, lt: endDate },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.aggregate({
        where: {
          bookId: dto.bookId,
          premiumPayoutId: { not: null },
          date: { gte: startDate, lt: endDate },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.findMany({
        where: {
          bookId: dto.bookId,
          transferId: { not: null },
          type: {
            in: [TransactionType.TRANSFER_IN, TransactionType.TRANSFER_OUT],
          },
          date: { gte: startDate, lt: endDate },
        },
        select: TRANSFER_LEG_SELECT,
      }),
    ]);
    // Money sent to and received from other books (savings books among them), per book.
    const moved = groupMovedBetweenBooks(dto.bookId, transferLegs);

    const totalIncome = typeTotal(totals, TransactionType.INCOME);
    const totalExpense = typeTotal(totals, TransactionType.EXPENSE);
    // Transfers and wallet opening balances move the book's cash but are never income or
    // spending, so they count in the balances below and nowhere else.
    const transferCashIn = typeTotal(totals, TransactionType.TRANSFER_IN);
    const transferCashOut = typeTotal(totals, TransactionType.TRANSFER_OUT);
    const walletOpeningCashIn = typeTotal(
      totals,
      TransactionType.OPENING_BALANCE,
    );
    const openingBalance = netOfTypeTotals(openingTotals);
    const loanCashIn = typeTotal(loanTotals, TransactionType.INCOME);
    const loanCashOut = typeTotal(loanTotals, TransactionType.EXPENSE);
    // DPS installments are savings and payouts return them, so like loan cash they move the
    // balance without counting as ordinary income or spending.
    const dpsCashIn = typeTotal(dpsTotals, TransactionType.INCOME);
    const dpsCashOut = typeTotal(dpsTotals, TransactionType.EXPENSE);
    // An insurance payout returns what the premiums paid in, like a DPS payout. (The
    // premiums themselves stay ordinary bills.)
    const premiumCashIn = premiumPayouts._sum.amount ?? new Prisma.Decimal(0);
    const availableCash = openingBalance
      .plus(totalIncome)
      .plus(loanCashIn)
      .plus(dpsCashIn)
      .plus(premiumCashIn)
      .plus(transferCashIn)
      .plus(walletOpeningCashIn);
    const closingBalance = availableCash
      .minus(totalExpense)
      .minus(loanCashOut)
      .minus(dpsCashOut)
      .minus(transferCashOut);
    const cashShortfall = Prisma.Decimal.max(0, closingBalance.negated());
    const netSavings = totalIncome.minus(totalExpense);
    const savingsRate = totalIncome.gt(0)
      ? netSavings.div(totalIncome).times(100)
      : new Prisma.Decimal(0);

    return {
      totalIncome: toAmount(totalIncome),
      totalExpense: toAmount(totalExpense),
      loanCashIn: toAmount(loanCashIn),
      loanCashOut: toAmount(loanCashOut),
      dpsCashIn: toAmount(dpsCashIn),
      dpsCashOut: toAmount(dpsCashOut),
      premiumCashIn: toAmount(premiumCashIn),
      movedOut: movedResponse(moved.out),
      movedIn: movedResponse(moved.in),
      netSavings: toAmount(netSavings),
      savingsRate: toAmount(savingsRate),
      openingBalance: toAmount(openingBalance),
      availableCash: toAmount(availableCash),
      closingBalance: toAmount(closingBalance),
      cashShortfall: toAmount(cashShortfall),
    };
  }

  async getCategoryBreakdown(userId: string, dto: MonthlyInsightDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const groupedExpenses = await this.prisma.transaction.groupBy({
      by: ['categoryId'],
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
        premiumPayoutId: null,
        type: TransactionType.EXPENSE,
        date: { gte: startDate, lt: endDate },
      },
      _sum: { amount: true },
      orderBy: { _sum: { amount: 'desc' } },
    });

    if (groupedExpenses.length === 0) return [];

    const categoryIds = groupedExpenses
      .map((g) => g.categoryId)
      .filter(Boolean) as string[];
    const categories = await this.prisma.category.findMany({
      where: { id: { in: categoryIds } },
      select: { id: true, name: true },
    });

    const categoryMap = new Map(categories.map((c) => [c.id, c.name]));

    const breakdown = new Map<string, number>();

    for (const expense of groupedExpenses) {
      const name = expense.categoryId
        ? (categoryMap.get(expense.categoryId) ?? 'Uncategorized')
        : 'Uncategorized';
      const amount = new Prisma.Decimal(expense._sum.amount ?? 0).toNumber();

      breakdown.set(name, (breakdown.get(name) ?? 0) + amount);
    }

    const categoriesByTotal = Array.from(breakdown, ([name, value]) => ({
      name,
      value: Math.round(value * 100) / 100,
    })).sort((a, b) => b.value - a.value);
    const top5 = categoriesByTotal.slice(0, 5);
    const otherTotal = categoriesByTotal
      .slice(5)
      .reduce((sum, category) => sum + category.value, 0);

    if (otherTotal > 0) top5.push({ name: 'Other', value: otherTotal });

    return top5;
  }

  async getYearlyTrend(userId: string, dto: YearlyInsightDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const startDate = dayjs(`${dto.year}-01-01`).startOf('year').toDate();
    const endDate = dayjs(`${dto.year}-01-01`)
      .add(1, 'year')
      .startOf('year')
      .toDate();

    const transactions = await this.prisma.transaction.findMany({
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
        premiumPayoutId: null,
        type: { in: [TransactionType.INCOME, TransactionType.EXPENSE] },
        date: { gte: startDate, lt: endDate },
      },
      select: { type: true, amount: true, date: true },
    });

    const monthlyData = Array.from({ length: 12 }, (_, i) => ({
      month: dayjs().month(i).format('MMM'),
      income: 0,
      expense: 0,
      net: 0,
    }));

    for (const tx of transactions) {
      const monthIndex = dayjs(tx.date).month();
      // Transfers and opening balances are neither income nor spending.
      if (tx.type === TransactionType.INCOME) {
        monthlyData[monthIndex].income += new Prisma.Decimal(
          tx.amount,
        ).toNumber();
      } else if (tx.type === TransactionType.EXPENSE) {
        monthlyData[monthIndex].expense += new Prisma.Decimal(
          tx.amount,
        ).toNumber();
      }
    }

    return monthlyData.map((m) => ({
      ...m,
      net: Math.round((m.income - m.expense) * 100) / 100,
      income: Math.round(m.income * 100) / 100,
      expense: Math.round(m.expense * 100) / 100,
    }));
  }

  async getFixedVsVariable(userId: string, dto: MonthlyInsightDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const transactions = await this.prisma.transaction.findMany({
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
        premiumPayoutId: null,
        type: TransactionType.EXPENSE,
        date: { gte: startDate, lt: endDate },
      },
      select: { amount: true, recurringExpenseId: true },
    });

    let fixed = 0;
    let variable = 0;

    for (const tx of transactions) {
      if (tx.recurringExpenseId) {
        fixed += new Prisma.Decimal(tx.amount).toNumber();
      } else {
        variable += new Prisma.Decimal(tx.amount).toNumber();
      }
    }

    return [
      { name: 'Fixed', value: Math.round(fixed * 100) / 100 },
      { name: 'Variable', value: Math.round(variable * 100) / 100 },
    ];
  }

  async getPaymentMethodBreakdown(userId: string, dto: MonthlyInsightDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const groupedExpenses = await this.prisma.transaction.groupBy({
      by: ['paymentMethodId'],
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
        premiumPayoutId: null,
        type: TransactionType.EXPENSE,
        date: { gte: startDate, lt: endDate },
      },
      _sum: { amount: true },
      orderBy: { _sum: { amount: 'desc' } },
    });

    if (groupedExpenses.length === 0) return [];

    const methodIds = groupedExpenses
      .map((g) => g.paymentMethodId)
      .filter(Boolean) as string[];

    const methods = await this.prisma.paymentMethod.findMany({
      where: { id: { in: methodIds } },
      select: { id: true, name: true },
    });

    const methodMap = new Map(methods.map((m) => [m.id, m.name]));
    const breakdown = new Map<string, number>();

    for (const expense of groupedExpenses) {
      const name = expense.paymentMethodId
        ? (methodMap.get(expense.paymentMethodId) ?? 'Unspecified')
        : 'Unspecified';
      const amount = new Prisma.Decimal(expense._sum.amount ?? 0).toNumber();

      breakdown.set(name, (breakdown.get(name) ?? 0) + amount);
    }

    return Array.from(breakdown, ([name, value]) => ({
      name,
      value: Math.round(value * 100) / 100,
    })).sort((a, b) => b.value - a.value);
  }

  async getTopTransactions(userId: string, dto: MonthlyInsightDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    return this.prisma.transaction.findMany({
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
        premiumPayoutId: null,
        type: TransactionType.EXPENSE,
        date: { gte: startDate, lt: endDate },
      },
      orderBy: { amount: 'desc' },
      take: 5,
      select: {
        id: true,
        amount: true,
        remark: true,
        date: true,
        category: { select: { name: true } },
        paymentMethod: { select: { name: true } },
      },
    });
  }
}
