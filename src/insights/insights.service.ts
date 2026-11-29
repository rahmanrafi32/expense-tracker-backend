import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import dayjs from 'dayjs';
import { MonthlyInsightDto, YearlyInsightDto } from './dto/insights.dto';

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

  private async ensureBookOwnership(userId: string, bookId: string) {
    const book = await this.prisma.book.findFirst({
      where: { id: bookId, userId },
      select: { id: true },
    });

    if (!book) throw new NotFoundException(`Book ${bookId} not found`);
  }

  async getMonthlyOverview(userId: string, dto: MonthlyInsightDto) {
    await this.ensureBookOwnership(userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const [totals, openingTotals, loanTotals, dpsTotals] = await Promise.all([
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: {
          bookId: dto.bookId,
          loanId: null,
          dpsId: null,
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
    ]);

    const totalIncome = new Prisma.Decimal(
      totals.find((t) => t.type === TransactionType.INCOME)?._sum.amount ?? 0,
    ).toNumber();
    const totalExpense = new Prisma.Decimal(
      totals.find((t) => t.type === TransactionType.EXPENSE)?._sum.amount ?? 0,
    ).toNumber();
    const openingIncome = new Prisma.Decimal(
      openingTotals.find((t) => t.type === TransactionType.INCOME)?._sum
        .amount ?? 0,
    ).toNumber();
    const openingExpense = new Prisma.Decimal(
      openingTotals.find((t) => t.type === TransactionType.EXPENSE)?._sum
        .amount ?? 0,
    ).toNumber();
    const openingBalance = openingIncome - openingExpense;
    const loanCashIn = new Prisma.Decimal(
      loanTotals.find((t) => t.type === TransactionType.INCOME)?._sum.amount ??
        0,
    ).toNumber();
    const loanCashOut = new Prisma.Decimal(
      loanTotals.find((t) => t.type === TransactionType.EXPENSE)?._sum.amount ??
        0,
    ).toNumber();
    // DPS installments are savings and payouts return them, so like loan cash they move the
    // balance without counting as ordinary income or spending.
    const dpsCashIn = new Prisma.Decimal(
      dpsTotals.find((t) => t.type === TransactionType.INCOME)?._sum.amount ??
        0,
    ).toNumber();
    const dpsCashOut = new Prisma.Decimal(
      dpsTotals.find((t) => t.type === TransactionType.EXPENSE)?._sum.amount ??
        0,
    ).toNumber();
    const availableCash = openingBalance + totalIncome + loanCashIn + dpsCashIn;
    const closingBalance =
      availableCash - totalExpense - loanCashOut - dpsCashOut;
    const cashShortfall = Math.max(0, -closingBalance);
    const netSavings = totalIncome - totalExpense;
    const savingsRate = totalIncome > 0 ? (netSavings / totalIncome) * 100 : 0;

    return {
      totalIncome,
      totalExpense,
      loanCashIn,
      loanCashOut,
      dpsCashIn,
      dpsCashOut,
      netSavings,
      savingsRate: Math.round(savingsRate * 100) / 100,
      openingBalance: Math.round(openingBalance * 100) / 100,
      availableCash: Math.round(availableCash * 100) / 100,
      closingBalance: Math.round(closingBalance * 100) / 100,
      cashShortfall: Math.round(cashShortfall * 100) / 100,
    };
  }

  async getCategoryBreakdown(userId: string, dto: MonthlyInsightDto) {
    await this.ensureBookOwnership(userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const groupedExpenses = await this.prisma.transaction.groupBy({
      by: ['categoryId'],
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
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
    await this.ensureBookOwnership(userId, dto.bookId);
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
      if (tx.type === TransactionType.INCOME) {
        monthlyData[monthIndex].income += new Prisma.Decimal(
          tx.amount,
        ).toNumber();
      } else {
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
    await this.ensureBookOwnership(userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const transactions = await this.prisma.transaction.findMany({
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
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
    await this.ensureBookOwnership(userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    const groupedExpenses = await this.prisma.transaction.groupBy({
      by: ['paymentMethodId'],
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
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
    await this.ensureBookOwnership(userId, dto.bookId);
    const { startDate, endDate } = this.getMonthDateRange(dto.month, dto.year);

    return this.prisma.transaction.findMany({
      where: {
        bookId: dto.bookId,
        loanId: null,
        dpsId: null,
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
