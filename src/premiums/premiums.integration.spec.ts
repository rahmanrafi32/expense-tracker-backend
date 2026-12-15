import { randomUUID } from 'node:crypto';
import {
  BookType,
  PremiumPaymentSource,
  PremiumStatus,
  RecurringKind,
  TransactionType,
} from '@prisma/client';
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
import { RecurringExpenseService } from '../recurring-expense/recurring-expense.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { CreateTransactionDto } from '../transaction/dto/create-transaction.dto';
import { TransactionService } from '../transaction/transaction.service';
import { TransferService } from '../transfer/transfer.service';
import { CreatePremiumDto } from './dto/premium.dto';
import { premiumToday } from './premium-progress';
import { PremiumsService } from './premiums.service';

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
describeWithDatabase('Premiums (database)', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let books: BookService;
  let transactions: TransactionService;
  let bills: RecurringExpenseService;
  let transfers: TransferService;
  let premiums: PremiumsService;
  let insights: InsightsService;
  let cashFlow: CashFlowService;
  let userId: string;
  let insurance: string;
  let salary: string;

  /** A new book with its main wallet; returns both ids. */
  const newBook = async (
    name: string,
    type: BookType = BookType.OPERATING,
    openingBalance?: string,
  ) => {
    const book = await books.create(userId, {
      name,
      currency: 'BDT',
      type,
      mainWallet: { name: `${name} bank`, kind: 'BANK', openingBalance },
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

  const income = (bookId: string, amount: string) =>
    transactions.create(userId, {
      bookId,
      type: TransactionType.INCOME,
      amount,
      date: new Date().toISOString(),
      categoryId: salary,
      autoAllocate: true,
    } as CreateTransactionDto);

  const bill = (id: string) =>
    prisma.reccuringExpenses.findUniqueOrThrow({
      where: { id },
      include: { sinkingFund: true },
    });

  /** `YYYY-MM-DD`, `months` from this month, on the 10th. */
  const tenth = (months: number) =>
    dayjs().add(months, 'month').date(10).format('YYYY-MM-DD');

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl!, 'premiums_test');
    prisma = database.prisma;
    const balance = new BalanceService();
    const allocation = new AllocationService(prisma);
    books = new BookService(prisma, balance);
    transactions = new TransactionService(prisma, balance, allocation);
    transfers = new TransferService(prisma, balance, allocation);
    bills = new RecurringExpenseService(prisma, balance, allocation, transfers);
    premiums = new PremiumsService(
      prisma,
      balance,
      allocation,
      transfers,
      bills,
    );
    insights = new InsightsService(prisma);
    cashFlow = new CashFlowService(prisma, new SpendingTrendsService(prisma));
    await seedSystemRows(prisma);
    userId = (
      await prisma.user.create({
        data: {
          firstName: 'premium',
          lastName: 'Test',
          email: `premium-${randomUUID()}@example.invalid`,
          password: 'unused',
        },
      })
    ).id;
    insurance = (
      await prisma.category.create({ data: { name: 'Insurance', userId } })
    ).id;
    salary = (
      await prisma.category.create({
        data: { name: 'Salary', userId, isIncome: true },
      })
    ).id;
  }, 60_000);

  afterAll(() => database?.drop());

  it('pays a premium through its bill, counts it, ends the bill after the last one, and reverses', async () => {
    const book = await newBook('Household', BookType.OPERATING, '50000.00');
    // Four monthly premiums of ৳1,000 from three months ago; two were paid before the app.
    const created = await premiums.create(userId, {
      bookId: book.bookId,
      name: 'Health cover',
      provider: 'MetLife',
      policyNumber: 'MLB-1',
      amount: '1000.00',
      frequency: 'MONTHLY',
      firstDueDate: tenth(-3),
      totalPremiums: 4,
      paidSoFarCount: 2,
      categoryId: insurance,
      bill: { walletId: book.mainId },
    });

    expect(created).toMatchObject({
      paidCount: 2,
      pendingCount: 2,
      importedCount: 0,
      openingPaidCount: 2,
      nextDueDate: tenth(-1),
    });
    expect(created.totalPaid.toFixed(2)).toBe('2000.00');
    const billId = created.recurringExpenseId!;
    // The bill is due when the next unpaid premium is; a monthly bill has no sinking fund.
    const made = await bill(billId);
    expect(dayjs(made.nextDueDate).format('YYYY-MM-DD')).toBe(tenth(-1));
    expect(made.sinkingFund).toBeNull();
    const [listed] = await bills.findAllByBook(userId, book.bookId);
    expect(listed.premium).toMatchObject({
      id: created.id,
      paidCount: 2,
      totalPremiums: 4,
    });

    // Paying the bill from Recurring records premium 3.
    await bills.markPaid(userId, billId);
    const third = await premiums.findOne(userId, created.id);
    expect(third).toMatchObject({ paidCount: 3, pendingCount: 1 });
    expect(third.payments).toHaveLength(1);
    expect(third.payments[0]).toMatchObject({
      premiumNo: 3,
      source: PremiumPaymentSource.RECORDED,
      reversible: true,
    });
    expect(await bookTotal(book.bookId)).toBe('49000.00');

    // Cash flow projects only the one premium left, not the bill every month.
    const months = await cashFlow.getMonths(userId, {
      bookId: book.bookId,
      months: 3,
    });
    expect(months.reduce((sum, month) => sum + month.bills, 0)).toBe(1000);

    // Paying from the premium does the same; the last premium ends the bill.
    const last = await premiums.pay(userId, created.id, {});
    expect(last).toMatchObject({ paidCount: 4, isPaidUp: true });
    expect(last.totalPaid.toFixed(2)).toBe('4000.00');
    expect((await bill(billId)).endedAt).not.toBeNull();
    await expect(bills.markPaid(userId, billId)).rejects.toThrow(
      "isn't due any more",
    );
    expect(
      (await bills.getSummary(userId, book.bookId)).dueThisMonthCount,
    ).toBe(0);

    // The rows that paid it say so, and are corrected from the premium only.
    const latest = last.payments[0];
    const { data: rows } = await transactions.findAllByBook(
      userId,
      book.bookId,
    );
    expect(
      rows.find((row) => row.id === latest.transactionId)?.premium,
    ).toEqual({ id: created.id, name: 'Health cover', role: 'PAYMENT' });
    expect(
      (await transactions.findOne(userId, latest.transactionId)).premium,
    ).toMatchObject({ role: 'PAYMENT' });
    await expect(
      transactions.remove(userId, latest.transactionId),
    ).rejects.toThrow('Reverse the payment from the premium');
    await expect(
      transactions.update(userId, latest.transactionId, { remark: 'x' }),
    ).rejects.toThrow('Reverse the payment from the premium');
    await expect(
      premiums.reversePayment(userId, created.id, last.payments[1].id),
    ).rejects.toThrow('Only the latest payment can be reversed');

    // Reversing the last premium puts the bill back: due again, on its old date.
    const dueBefore = (await bill(billId)).nextDueDate;
    const reversed = await premiums.reversePayment(
      userId,
      created.id,
      latest.id,
    );
    expect(reversed).toMatchObject({ paidCount: 3, isPaidUp: false });
    const restored = await bill(billId);
    expect(restored.endedAt).toBeNull();
    expect(restored.nextDueDate.getTime()).toBeLessThan(dueBefore.getTime());
    expect(await bookTotal(book.bookId)).toBe('49000.00');
  });

  it('keeps a premium and its bill due, not overdue, during the grace period', async () => {
    const book = await newBook('Grace', BookType.OPERATING, '50000.00');
    // Due nine days ago, like a 7 Oct premium on 16 Oct, with the default 30 days of grace.
    const due = dayjs(premiumToday()).subtract(9, 'day').format('YYYY-MM-DD');
    const created = await premiums.create(userId, {
      bookId: book.bookId,
      name: 'Life cover',
      amount: '12000.00',
      frequency: 'YEARLY',
      firstDueDate: due,
      totalPremiums: 10,
      categoryId: insurance,
      bill: { walletId: book.mainId },
    });
    expect(created).toMatchObject({
      graceDays: 30,
      nextDueDate: due,
      graceEndsOn: dayjs(due).add(30, 'day').format('YYYY-MM-DD'),
      isInGrace: true,
      isOverdue: false,
    });
    const [inGrace] = await bills.findAllByBook(userId, book.bookId);
    expect(inGrace).toMatchObject({
      status: 'UNPAID',
      premium: { graceDays: 30 },
    });

    // Without grace the same premium, and its bill, are overdue.
    const strict = await premiums.update(userId, created.id, { graceDays: 0 });
    expect(strict).toMatchObject({ isInGrace: false, isOverdue: true });
    const [overdue] = await bills.findAllByBook(userId, book.bookId);
    expect(overdue.status).toBe('OVERDUE');
  });

  it("puts a yearly premium's sinking fund back when its payment is reversed", async () => {
    const book = await newBook('Insured', BookType.OPERATING);
    const created = await premiums.create(userId, {
      bookId: book.bookId,
      name: 'Life policy',
      amount: '12000.00',
      frequency: 'YEARLY',
      firstDueDate: tenth(1),
      totalPremiums: 10,
      categoryId: insurance,
      bill: {},
    });
    const billId = created.recurringExpenseId!;
    const fund = (await bill(billId)).sinkingFund!;
    expect(fund.targetAmount.toFixed(2)).toBe('12000.00');

    // Salary arrives and a month's share (৳1,000) is saved for it; say a year's saving is in.
    await income(book.bookId, '20000.00');
    expect(await unallocated(book.bookId)).toBe('19000.00');
    await prisma.sinkingFund.update({
      where: { id: fund.id },
      data: { savedAmount: '12000.00' },
    });

    // Paid from the fund: the fund starts a new cycle, no unallocated money is used.
    await bills.markPaid(userId, billId);
    const paid = await bill(billId);
    expect(paid.sinkingFund!.savedAmount.toFixed(2)).toBe('0.00');
    expect(await unallocated(book.bookId)).toBe('19000.00');
    expect(await bookTotal(book.bookId)).toBe('8000.00');

    // More salary: the new cycle saves another ৳1,000.
    await income(book.bookId, '5000.00');
    expect(await unallocated(book.bookId)).toBe('23000.00');

    const [payment] = (await premiums.findOne(userId, created.id)).payments;
    await premiums.reversePayment(userId, created.id, payment.id);
    const back = await bill(billId);
    // The full fund is back for the premium, and the new cycle's saving is unallocated again.
    expect(back.sinkingFund!.savedAmount.toFixed(2)).toBe('12000.00');
    expect(back.sinkingFund!.cycleStartedAt?.getTime()).toBe(
      fund.cycleStartedAt?.getTime(),
    );
    expect(dayjs(back.nextDueDate).format('YYYY-MM-DD')).toBe(tenth(1));
    expect(await unallocated(book.bookId)).toBe('24000.00');
    expect(await bookTotal(book.bookId)).toBe('25000.00');
    expect(
      await prisma.sinkingFundDeposit.count({
        where: { sinkingFundId: fund.id },
      }),
    ).toBe(1);
  });

  it('attaches an existing bill: imports its payments, keeps its fund, and detaches', async () => {
    const book = await newBook('Existing', BookType.OPERATING, '10000.00');
    const existing = await bills.create(userId, {
      bookId: book.bookId,
      name: 'Pension plan',
      amount: '500.00',
      frequency: 'MONTHLY',
      categoryId: insurance,
      nextDueDate: dayjs().subtract(1, 'month').toDate(),
    });
    await bills.markPaid(userId, existing.id);
    await bills.markPaid(userId, existing.id);

    const mismatched = await bills.create(userId, {
      bookId: book.bookId,
      name: 'Other plan',
      amount: '600.00',
      frequency: 'MONTHLY',
      categoryId: insurance,
      nextDueDate: new Date(),
    });
    const base = {
      bookId: book.bookId,
      name: 'Pension plan',
      amount: '500.00',
      frequency: 'MONTHLY',
      firstDueDate: tenth(-6),
      totalPremiums: 12,
    } as CreatePremiumDto;
    await expect(
      premiums.create(userId, { ...base, recurringExpenseId: mismatched.id }),
    ).rejects.toThrow('amount and frequency must match');

    // The policy has had five premiums: the bill's two, and three before the app.
    const attached = await premiums.create(userId, {
      ...base,
      recurringExpenseId: existing.id,
      paidSoFarCount: 5,
    });
    expect(attached).toMatchObject({
      importedCount: 2,
      openingPaidCount: 3,
      paidCount: 5,
      pendingCount: 7,
    });
    expect(attached.openingPaidAmount.toFixed(2)).toBe('1500.00');
    expect(attached.totalPaid.toFixed(2)).toBe('2500.00');
    expect(attached.payments.map((payment) => payment.premiumNo)).toEqual([
      5, 4,
    ]);
    // Imported payments are history: not reversible, and locked on the transaction endpoints.
    expect(attached.payments.every((payment) => !payment.reversible)).toBe(
      true,
    );
    await expect(
      premiums.reversePayment(userId, attached.id, attached.payments[0].id),
    ).rejects.toThrow("can't be reversed here");
    await expect(
      transactions.remove(userId, attached.payments[0].transactionId),
    ).rejects.toThrow('Reverse the payment from the premium');
    // The bill's amount now follows the premium.
    await expect(
      bills.update(userId, existing.id, { amount: '700' }),
    ).rejects.toThrow('from the premium');

    // A new amount on the premium moves the bill with it.
    await premiums.update(userId, attached.id, { amount: '550.00' });
    expect((await bill(existing.id)).amount.toFixed(2)).toBe('550.00');

    // Detaching drops the imported payments and keeps the opening ones.
    const detached = await premiums.update(userId, attached.id, {
      recurringExpenseId: null,
    });
    expect(detached).toMatchObject({
      recurringExpenseId: null,
      paidCount: 3,
      payments: [],
    });
    const [listed] = (await bills.findAllByBook(userId, book.bookId)).filter(
      (item) => item.id === existing.id,
    );
    expect(listed.premium).toBeNull();
  });

  it('pays a TRANSFER bill as a transfer leg, which only the premium can undo', async () => {
    const expense = await newBook('Spending', BookType.OPERATING, '30000.00');
    const savings = await newBook('Policy savings', BookType.ESCROW);
    const created = await premiums.create(userId, {
      bookId: expense.bookId,
      name: 'Child plan',
      amount: '3000.00',
      frequency: 'QUARTERLY',
      firstDueDate: tenth(0),
      totalPremiums: 8,
      bill: {
        kind: RecurringKind.TRANSFER,
        walletId: expense.mainId,
        transferToWalletId: savings.mainId,
      },
    });
    // A transfer is the saving itself, so its bill has no sinking fund.
    expect((await bill(created.recurringExpenseId!)).sinkingFund).toBeNull();

    const paid = await premiums.pay(userId, created.id, {});
    expect(paid.paidCount).toBe(1);
    const leg = await prisma.transaction.findUniqueOrThrow({
      where: { id: paid.payments[0].transactionId },
    });
    expect(leg.type).toBe(TransactionType.TRANSFER_OUT);
    expect(await bookTotal(expense.bookId)).toBe('27000.00');
    expect(await bookTotal(savings.bookId)).toBe('3000.00');
    await expect(transfers.remove(userId, leg.transferId!)).rejects.toThrow(
      'paid a premium',
    );
    // Both legs and the transfer say which premium it paid, so apps can hide Delete in either book.
    const named = { id: created.id, name: 'Child plan' };
    expect((await transfers.findOne(userId, leg.transferId!)).premium).toEqual(
      named,
    );
    const { data: savingsRows } = await transactions.findAllByBook(
      userId,
      savings.bookId,
    );
    expect(
      savingsRows.find((row) => row.type === TransactionType.TRANSFER_IN)
        ?.premium,
    ).toEqual({ ...named, role: 'PAYMENT' });

    await premiums.reversePayment(userId, created.id, paid.payments[0].id);
    expect(
      await prisma.transfer.count({ where: { id: leg.transferId! } }),
    ).toBe(0);
    expect(await bookTotal(expense.bookId)).toBe('30000.00');
    expect(await bookTotal(savings.bookId)).toBe('0.00');
    expect(
      dayjs((await bill(created.recurringExpenseId!)).nextDueDate).format(
        'YYYY-MM-DD',
      ),
    ).toBe(tenth(0));
  });

  it('records a payout that moves the balance but is not income; reopening undoes it', async () => {
    const book = await newBook('Retirement', BookType.OPERATING, '1000.00');
    const today = premiumToday();
    const yesterday = dayjs(today).subtract(1, 'day').format('YYYY-MM-DD');
    const created = await premiums.create(userId, {
      bookId: book.bookId,
      name: 'Old pension',
      amount: '200.00',
      frequency: 'YEARLY',
      firstDueDate: dayjs(today).subtract(5, 'year').format('YYYY-MM-DD'),
      totalPremiums: 5,
      paidSoFarCount: 4,
      maturityDate: yesterday,
      maturityAmount: '1500.00',
      categoryId: insurance,
    });
    expect(created.recurringExpenseId).toBeNull();

    // A premium without a bill posts its own expense.
    const paid = await premiums.pay(userId, created.id, { date: today });
    expect(paid).toMatchObject({ paidCount: 5, isPaidUp: true });
    const row = await prisma.transaction.findUniqueOrThrow({
      where: { id: paid.payments[0].transactionId },
    });
    expect(row).toMatchObject({
      type: TransactionType.EXPENSE,
      categoryId: insurance,
      remark: 'Premium 5/5 · Old pension',
    });

    await expect(
      premiums.close(userId, created.id, {
        kind: PremiumStatus.MATURED,
        amount: '1500.00',
        date: dayjs(yesterday).subtract(1, 'day').format('YYYY-MM-DD'),
      }),
    ).rejects.toThrow('Record it as surrendered instead');
    const closed = await premiums.close(userId, created.id, {
      kind: PremiumStatus.MATURED,
      amount: '1500.00',
      date: today,
    });
    expect(closed).toMatchObject({ status: PremiumStatus.MATURED });
    expect(await bookTotal(book.bookId)).toBe('2300.00');

    const overview = await insights.getMonthlyOverview(userId, {
      bookId: book.bookId,
      month: dayjs(today).month() + 1,
      year: dayjs(today).year(),
    });
    expect(overview).toMatchObject({
      totalIncome: 0,
      totalExpense: 200,
      premiumCashIn: 1500,
    });
    const payout = await prisma.transaction.findFirstOrThrow({
      where: { premiumPayoutId: created.id },
    });
    expect((await transactions.findOne(userId, payout.id)).premium).toEqual({
      id: created.id,
      name: 'Old pension',
      role: 'PAYOUT',
    });
    await expect(transactions.remove(userId, payout.id)).rejects.toThrow(
      'Reopen the premium',
    );

    await premiums.reopen(userId, created.id);
    expect(await bookTotal(book.bookId)).toBe('800.00');
    expect(
      await prisma.transaction.count({
        where: { premiumPayoutId: created.id },
      }),
    ).toBe(0);
  });

  it("deleting a book removes its premiums and their payments' links", async () => {
    const book = await newBook('Short-lived', BookType.OPERATING, '5000.00');
    const created = await premiums.create(userId, {
      bookId: book.bookId,
      name: 'Travel cover',
      amount: '400.00',
      frequency: 'MONTHLY',
      firstDueDate: tenth(0),
      totalPremiums: 3,
      categoryId: insurance,
      bill: {},
    });
    await premiums.pay(userId, created.id, {});

    await books.remove(book.bookId, userId);
    expect(await prisma.premium.count({ where: { id: created.id } })).toBe(0);
    expect(
      await prisma.premiumPayment.count({ where: { premiumId: created.id } }),
    ).toBe(0);
  });
});
