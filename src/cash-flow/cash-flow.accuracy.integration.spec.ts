import { randomUUID } from 'node:crypto';
import { BookType } from '@prisma/client';
import dayjs, { Dayjs } from 'dayjs';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { BookService } from '../book/book.service';
import { CreateBookDto } from '../book/dto/create-book.dto';
import { PrismaService } from '../database/prisma.service';
import {
  createTestDatabase,
  describeWithDatabase,
  seedSystemRows,
  TestDatabase,
  testDatabaseUrl,
} from '../database/test-database.test-helper';
import { RecurringExpenseService } from '../recurring-expense/recurring-expense.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { CreateTransactionDto } from '../transaction/dto/create-transaction.dto';
import { TransactionService } from '../transaction/transaction.service';
import { TransferService } from '../transfer/transfer.service';
import { CashFlowService } from './cash-flow.service';

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
// Dates are relative to today, so every check holds whichever day the tests run.
describeWithDatabase('Cash-flow projection accuracy (database)', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let books: BookService;
  let transactions: TransactionService;
  let bills: RecurringExpenseService;
  let cashFlow: CashFlowService;
  let userId: string;
  let food: string;
  let salary: string;

  const today = () => dayjs().startOf('day');
  /** Noon on `day` of the month `offset` months from this one (clamped to its length). */
  const dayOfMonth = (offset: number, day: number): Dayjs => {
    const month = today().startOf('month').add(offset, 'month');
    return month.date(Math.min(day, month.daysInMonth())).hour(12);
  };

  const newBook = async (name: string) =>
    (
      await books.create(userId, {
        name,
        currency: 'BDT',
        type: BookType.OPERATING,
        mainWallet: { name: 'City Bank', kind: 'BANK' },
      } as CreateBookDto)
    ).id;

  const record = (
    bookId: string,
    type: 'INCOME' | 'EXPENSE',
    amount: string,
    date: Dayjs,
  ) =>
    transactions.create(userId, {
      bookId,
      type,
      amount,
      date: date.toISOString(),
      categoryId: type === 'INCOME' ? salary : food,
    } as CreateTransactionDto);

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl!, 'cash_flow_test');
    prisma = database.prisma;
    const balance = new BalanceService(prisma);
    const allocation = new AllocationService(prisma);
    books = new BookService(prisma, balance);
    transactions = new TransactionService(prisma, balance, allocation);
    bills = new RecurringExpenseService(
      prisma,
      balance,
      allocation,
      new TransferService(prisma, balance, allocation),
    );
    cashFlow = new CashFlowService(prisma, new SpendingTrendsService(prisma));
    await seedSystemRows(prisma);
    userId = (
      await prisma.user.create({
        data: {
          firstName: 'cash',
          lastName: 'Flow',
          email: `cash-flow-${randomUUID()}@example.invalid`,
          password: 'unused',
        },
      })
    ).id;
    food = (await prisma.category.create({ data: { name: 'Food', userId } }))
      .id;
    salary = (
      await prisma.category.create({
        data: { name: 'Salary', userId, isIncome: true },
      })
    ).id;
  }, 60_000);

  afterAll(() => database?.drop());

  it('averages only the months the book was used, and pays income on the usual payday', async () => {
    const bookId = await newBook('Salary book');
    // Started two months ago: ৳90,000 salary on the 8th and ৳30,000 spent, each month.
    for (const offset of [-2, -1]) {
      await record(bookId, 'INCOME', '90000.00', dayOfMonth(offset, 8));
      await record(bookId, 'EXPENSE', '30000.00', dayOfMonth(offset, 15));
    }
    // Before this month's payday, part of the income has already come in.
    const beforePayday = today().date() < 8;
    if (beforePayday)
      await record(bookId, 'INCOME', '10000.00', today().hour(9));

    const months = await cashFlow.getMonths(userId, { bookId, months: 2 });
    const full = months.filter((month) => !month.partial);
    // Averaged over the two months in use, not three.
    expect(full.map((month) => month.income)).toEqual([90000, 90000]);
    for (const month of full) expect(month.spending).toBeCloseTo(30000, 0);

    // This month: the rest of the usual income on payday, or nothing once payday has passed.
    const thisMonth = months.find((month) => month.partial);
    if (thisMonth) expect(thisMonth.income).toBe(beforePayday ? 80000 : 0);

    // Next month's salary arrives on the 8th, not the 1st.
    const timeline = await cashFlow.getTimeline(userId, {
      bookId,
      days: dayOfMonth(1, 9).diff(today(), 'day') + 1,
    });
    const balanceOn = (date: Dayjs) =>
      timeline.find((day) => day.date === date.format('YYYY-MM-DD'))!.balance;
    const dailySpending = 30000 / dayOfMonth(1, 1).daysInMonth();
    expect(
      balanceOn(dayOfMonth(1, 8)) - balanceOn(dayOfMonth(1, 7)),
    ).toBeCloseTo(90000 - dailySpending, 1);
    expect(
      balanceOn(dayOfMonth(1, 2)) - balanceOn(dayOfMonth(1, 1)),
    ).toBeCloseTo(-dailySpending, 1);
  });

  it('counts a bill once, a standalone fund in full, and an overdue bill on the first day', async () => {
    const bookId = await newBook('Bills book');
    // A yearly bill next month: it gets its own sinking fund, the same money as the bill.
    await bills.create(userId, {
      bookId,
      name: 'Insurance',
      amount: '12000.00',
      frequency: 'YEARLY',
      nextDueDate: dayOfMonth(1, 20).toDate(),
      categoryId: food,
    });
    expect(
      await prisma.sinkingFund.count({
        where: { bookId, recurringExpenseId: { not: null } },
      }),
    ).toBe(1);
    // A standalone fund for a ৳5,000 purchase next month, ৳2,000 of it saved. Saving doesn't
    // move money out of the book, so the whole ৳5,000 leaves on the deadline.
    await prisma.sinkingFund.create({
      data: {
        bookId,
        name: 'Phone',
        targetAmount: '5000.00',
        savedAmount: '2000.00',
        deadline: dayOfMonth(1, 25).toDate(),
      },
    });
    // A yearly bill that was due five days ago and isn't paid.
    await bills.create(userId, {
      bookId,
      name: 'Internet',
      amount: '1500.00',
      frequency: 'YEARLY',
      nextDueDate: today().subtract(5, 'day').hour(12).toDate(),
      categoryId: food,
    });

    const months = await cashFlow.getMonths(userId, { bookId, months: 2 });
    const billsIn = (offset: number) =>
      months.find(
        (month) => month.month === dayOfMonth(offset, 1).format('YYYY-MM'),
      )?.bills ?? 0;
    // Next month: the insurance once (not again through its fund) and the whole phone target.
    // The overdue bill goes out on the first projected day (next month if today is the last).
    const overdueNextMonth = today().isSame(today().endOf('month'), 'day');
    expect(billsIn(1)).toBe(12000 + 5000 + (overdueNextMonth ? 1500 : 0));
    expect(billsIn(0)).toBe(overdueNextMonth ? 0 : 1500);

    // No income or spending history: the first day only pays the overdue bill.
    const [start, firstDay] = await cashFlow.getTimeline(userId, {
      bookId,
      days: 30,
    });
    expect(start.balance - firstDay.balance).toBe(1500);
  });
});
