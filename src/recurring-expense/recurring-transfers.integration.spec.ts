import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { BookType, RecurringKind, TransactionType } from '@prisma/client';
import dayjs from 'dayjs';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { BookService } from '../book/book.service';
import { CreateBookDto } from '../book/dto/create-book.dto';
import { CashFlowService } from '../cash-flow/cash-flow.service';
import { PrismaService } from '../database/prisma.service';
import {
  createTestDatabase,
  describeWithDatabase,
  seedSystemRows,
  TestDatabase,
  testDatabaseUrl,
} from '../database/test-database.test-helper';
import { InsightsService } from '../insights/insights.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { TransferService } from '../transfer/transfer.service';
import { WalletService } from '../wallet/wallet.service';
import { RecurringExpenseService } from './recurring-expense.service';

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
describeWithDatabase('Recurring transfers (database)', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let books: BookService;
  let wallets: WalletService;
  let bills: RecurringExpenseService;
  let insights: InsightsService;
  let cashFlow: CashFlowService;
  let userId: string;

  /** A new book with its main wallet; returns both ids. */
  const newBook = async (
    name: string,
    type: BookType,
    walletName: string,
    openingBalance?: string,
  ) => {
    const book = await books.create(userId, {
      name,
      currency: 'BDT',
      type,
      mainWallet: { name: walletName, kind: 'BANK', openingBalance },
    } as CreateBookDto);
    const main = await prisma.bookWallet.findFirstOrThrow({
      where: { bookId: book.id, isMain: true },
    });
    return { bookId: book.id, mainId: main.id };
  };

  const bookTotal = async (bookId: string) =>
    (
      await prisma.book.findUniqueOrThrow({ where: { id: bookId } })
    ).bookTotalAmount.toFixed(2);

  const unallocated = async (bookId: string) =>
    (
      await prisma.allocationBatch.aggregate({
        where: { bookId },
        _sum: { unallocatedAmount: true },
      })
    )._sum.unallocatedAmount?.toFixed(2) ?? '0.00';

  /** The ৳13,200 a month the Expense book sends to `toWalletId`. */
  const savingsBill = (bookId: string, walletId: string, toWalletId: string) =>
    bills.create(userId, {
      bookId,
      name: 'To UCB',
      amount: '13200.00',
      frequency: 'MONTHLY',
      // The 5th of next month, so what follows doesn't depend on today's date.
      nextDueDate: dayjs().add(1, 'month').date(5).hour(12).toDate(),
      kind: RecurringKind.TRANSFER,
      walletId,
      transferToWalletId: toWalletId,
    });

  const thisMonth = () => ({
    month: dayjs().month() + 1,
    year: dayjs().year(),
  });

  beforeAll(async () => {
    database = await createTestDatabase(
      testDatabaseUrl!,
      'recurring_transfers_test',
    );
    prisma = database.prisma;
    const balance = new BalanceService(prisma);
    const allocation = new AllocationService(prisma);
    books = new BookService(prisma, balance);
    wallets = new WalletService(prisma, balance);
    bills = new RecurringExpenseService(
      prisma,
      balance,
      allocation,
      new TransferService(prisma, balance, allocation),
    );
    insights = new InsightsService(prisma);
    cashFlow = new CashFlowService(prisma, new SpendingTrendsService(prisma));
    await seedSystemRows(prisma);
    userId = (
      await prisma.user.create({
        data: {
          firstName: 'recurring',
          lastName: 'Test',
          email: `recurring-${randomUUID()}@example.invalid`,
          password: 'unused',
        },
      })
    ).id;
  }, 60_000);

  afterAll(() => database?.drop());

  it('pays a recurring transfer as a transfer into savings, never as spending', async () => {
    const expense = await newBook(
      'Expense',
      BookType.OPERATING,
      'City Bank',
      '50000.00',
    );
    const savings = await newBook('UCB tracker', BookType.ESCROW, 'UCB');
    const bill = await savingsBill(
      expense.bookId,
      expense.mainId,
      savings.mainId,
    );

    // No category and no sinking fund; the list names where the money goes.
    expect(
      await prisma.sinkingFund.count({
        where: { recurringExpenseId: bill.id },
      }),
    ).toBe(0);
    const [listed] = await bills.findAllByBook(userId, expense.bookId);
    expect(listed).toMatchObject({
      kind: RecurringKind.TRANSFER,
      category: null,
      transferTo: {
        walletId: savings.mainId,
        walletName: 'UCB',
        bookId: savings.bookId,
        bookName: 'UCB tracker',
      },
    });

    const dueBefore = dayjs(bill.nextDueDate);
    const paid = await bills.markPaid(userId, bill.id);
    expect(paid.status).toBe('PAID');
    expect(
      dayjs(paid.nextDueDate).isSame(dueBefore.add(1, 'month'), 'day'),
    ).toBe(true);

    // One transfer: out of Expense (linked to the bill), into UCB tracker, allocated there.
    const legs = await prisma.transaction.findMany({
      where: {
        transferId: { not: null },
        bookId: { in: [expense.bookId, savings.bookId] },
      },
      select: {
        bookId: true,
        type: true,
        amount: true,
        recurringExpenseId: true,
      },
    });
    expect(
      legs.map((leg) => ({ ...leg, amount: leg.amount.toFixed(2) })),
    ).toEqual(
      expect.arrayContaining([
        {
          bookId: expense.bookId,
          type: TransactionType.TRANSFER_OUT,
          amount: '13200.00',
          recurringExpenseId: bill.id,
        },
        {
          bookId: savings.bookId,
          type: TransactionType.TRANSFER_IN,
          amount: '13200.00',
          recurringExpenseId: null,
        },
      ]),
    );
    expect(legs).toHaveLength(2);
    expect(
      await prisma.transaction.count({
        where: { recurringExpenseId: bill.id, type: TransactionType.EXPENSE },
      }),
    ).toBe(0);
    expect([
      await bookTotal(expense.bookId),
      await bookTotal(savings.bookId),
    ]).toEqual(['36800.00', '13200.00']);
    expect(await unallocated(savings.bookId)).toBe('13200.00');

    // Insights: no spending, but the money shows as sent to the savings book.
    const sent = await insights.getMonthlyOverview(userId, {
      bookId: expense.bookId,
      ...thisMonth(),
    });
    expect(sent).toMatchObject({
      totalExpense: 0,
      movedOut: [
        {
          bookId: savings.bookId,
          bookName: 'UCB tracker',
          bookType: BookType.ESCROW,
          amount: 13200,
        },
      ],
      movedIn: [],
      closingBalance: 36800,
    });
    const received = await insights.getMonthlyOverview(userId, {
      bookId: savings.bookId,
      ...thisMonth(),
    });
    expect(received).toMatchObject({
      totalIncome: 0,
      movedIn: [
        {
          bookId: expense.bookId,
          bookName: 'Expense',
          bookType: BookType.OPERATING,
          amount: 13200,
        },
      ],
    });

    // Paid a month early, the next payment is due on the 5th in two months' time; the forecast
    // counts each payment from then on as money to savings.
    const months = await cashFlow.getMonths(userId, {
      bookId: expense.bookId,
      months: 3,
    });
    const fullMonths = months.filter((month) => !month.partial);
    expect(fullMonths.map((month) => month.toSavings)).toEqual([
      0, 13200, 13200,
    ]);
    expect(months.every((month) => month.bills === 0)).toBe(true);
  });

  it('reports how much of the money sent went into the savings book bill funds', async () => {
    const expense = await newBook(
      'Salary account',
      BookType.OPERATING,
      'City Bank',
      '50000.00',
    );
    const savings = await newBook('Insurance savings', BookType.ESCROW, 'UCB');
    // The savings book pays a yearly premium, so it keeps a sinking fund for it.
    const insurance = await prisma.category.create({
      data: { name: 'Insurance', userId },
    });
    await bills.create(userId, {
      bookId: savings.bookId,
      name: 'Life insurance',
      amount: '79200.00',
      frequency: 'YEARLY',
      nextDueDate: dayjs().add(6, 'month').hour(12).toDate(),
      categoryId: insurance.id,
    });
    const transfer = await savingsBill(
      expense.bookId,
      expense.mainId,
      savings.mainId,
    );
    await bills.markPaid(userId, transfer.id);

    // What the savings book shared into its funds when the ৳13,200 arrived.
    const intoFunds = await prisma.reserveAllocation.aggregate({
      where: {
        type: 'SINKING_FUND',
        batch: {
          sourceTransaction: {
            bookId: savings.bookId,
            type: TransactionType.TRANSFER_IN,
          },
        },
      },
      _sum: { amount: true },
    });
    const forBills = Number(intoFunds._sum.amount ?? 0);
    expect(forBills).toBeGreaterThan(0);
    expect(forBills).toBeLessThanOrEqual(13200);

    const overview = await insights.getMonthlyOverview(userId, {
      bookId: expense.bookId,
      ...thisMonth(),
    });
    expect(overview.movedOut).toEqual([
      expect.objectContaining({
        bookName: 'Insurance savings',
        amount: 13200,
        forBills,
      }),
    ]);
    // Still a transfer: no spending in the book it left.
    expect(overview.totalExpense).toBe(0);
  });

  it('refuses to pay when the target wallet was deleted, and records nothing', async () => {
    const expense = await newBook(
      'Day to day',
      BookType.OPERATING,
      'City Bank',
      '20000.00',
    );
    const savings = await newBook('BRAC savings', BookType.ESCROW, 'BRAC');
    const spare = await wallets.create(userId, {
      bookId: savings.bookId,
      name: 'Spare',
      kind: 'BANK',
    });
    const bill = await savingsBill(expense.bookId, expense.mainId, spare.id);

    await wallets.remove(userId, spare.id);
    const [listed] = await bills.findAllByBook(userId, expense.bookId);
    expect(listed).toMatchObject({
      kind: RecurringKind.TRANSFER,
      transferTo: null,
    });

    await expect(bills.markPaid(userId, bill.id)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const after = await prisma.reccuringExpenses.findUniqueOrThrow({
      where: { id: bill.id },
    });
    expect(after.nextDueDate).toEqual(bill.nextDueDate);
    expect(
      await prisma.transaction.count({
        where: {
          bookId: { in: [expense.bookId, savings.bookId] },
          transferId: { not: null },
        },
      }),
    ).toBe(0);
    expect(await bookTotal(expense.bookId)).toBe('20000.00');
  });

  it('rolls everything back when the target wallet is archived', async () => {
    const expense = await newBook(
      'Household',
      BookType.OPERATING,
      'City Bank',
      '20000.00',
    );
    const savings = await newBook('DBBL savings', BookType.ESCROW, 'DBBL');
    const spare = await wallets.create(userId, {
      bookId: savings.bookId,
      name: 'Spare',
      kind: 'BANK',
    });
    const bill = await savingsBill(expense.bookId, expense.mainId, spare.id);
    await wallets.update(userId, spare.id, { archived: true });

    await expect(bills.markPaid(userId, bill.id)).rejects.toThrow(/archived/);
    const after = await prisma.reccuringExpenses.findUniqueOrThrow({
      where: { id: bill.id },
    });
    expect(after).toMatchObject({
      status: bill.status,
      nextDueDate: bill.nextDueDate,
    });
    expect(
      await prisma.transaction.count({
        where: {
          bookId: { in: [expense.bookId, savings.bookId] },
          transferId: { not: null },
        },
      }),
    ).toBe(0);
    expect([
      await bookTotal(expense.bookId),
      await bookTotal(savings.bookId),
    ]).toEqual(['20000.00', '0.00']);
  });
});
