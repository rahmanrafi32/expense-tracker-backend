import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { BookType, Prisma, TransactionType } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import dayjs from 'dayjs';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { BookService } from '../book/book.service';
import { CashFlowService } from '../cash-flow/cash-flow.service';
import { PrismaService } from '../database/prisma.service';
import {
  createTestDatabase,
  describeWithDatabase,
  seedSystemRows,
  TestDatabase,
  testDatabaseUrl,
} from '../database/test-database.test-helper';
import { DpsService } from '../dps/dps.service';
import { EmergencyEntryType } from '../emergency-funds/dto/create-emergency-fund.dto';
import { EmergencyService } from '../emergency-funds/emergency-funds.service';
import { InsightsService } from '../insights/insights.service';
import { LoansService } from '../loans/loans.service';
import { PaymentMethodService } from '../payment-method/payment-method.service';
import { SpendingTrendsService } from '../spending-trends/spending-trends.service';
import { CreateTransactionDto } from '../transaction/dto/create-transaction.dto';
import { TransactionService } from '../transaction/transaction.service';
import { sumSigned } from '../utils/transaction-sign';
import { WalletService } from '../wallet/wallet.service';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { TransferService } from './transfer.service';

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
describeWithDatabase('Wallets and transfers on PostgreSQL', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let services: ReturnType<typeof build>;
  let userId: string;
  let otherUserId: string;
  const method: Record<'city' | 'bkash' | 'nagad', string> = {
    city: '',
    bkash: '',
    nagad: '',
  };
  let food: string;
  let salary: string;

  const now = () => new Date().toISOString();
  const monthsAgo = (months: number) =>
    dayjs().subtract(months, 'month').toISOString();
  const today = () => dayjs().format('YYYY-MM-DD');
  const thisMonth = () => ({
    month: dayjs().month() + 1,
    year: dayjs().year(),
  });

  function build(db: PrismaService) {
    const balance = new BalanceService(db);
    const allocation = new AllocationService(db);
    return {
      balance,
      wallets: new WalletService(db, balance),
      transactions: new TransactionService(db, balance, allocation),
      transfers: new TransferService(db, balance, allocation),
      loans: new LoansService(db, balance, allocation),
      dps: new DpsService(db, balance, allocation),
      emergency: new EmergencyService(db, balance),
      insights: new InsightsService(db),
      cashFlow: new CashFlowService(db, new SpendingTrendsService(db)),
      methods: new PaymentMethodService(db),
      books: new BookService(db, balance),
    };
  }

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl!, 'wallet_test');
    prisma = database.prisma;
    services = build(prisma);
    await seedSystemRows(prisma);
    const user = (name: string) =>
      prisma.user.create({
        data: {
          firstName: name,
          lastName: 'Test',
          email: `${name}-${randomUUID()}@example.invalid`,
          password: 'unused',
        },
      });
    userId = (await user('wallet')).id;
    otherUserId = (await user('other')).id;
    for (const [key, name] of [
      ['city', 'City Bank'],
      ['bkash', 'bKash'],
      ['nagad', 'Nagad'],
    ] as const)
      method[key] = (
        await prisma.paymentMethod.create({ data: { name, userId } })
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

  const newBook = async (
    name: string,
    type: BookType = BookType.OPERATING,
    currency = 'BDT',
    owner = userId,
  ) =>
    (
      await prisma.book.create({
        data: { name, type, currency, userId: owner },
      })
    ).id;

  const row = (
    bookId: string,
    type: 'INCOME' | 'EXPENSE',
    amount: string,
    paymentMethodId: string,
    date = now(),
  ) =>
    services.transactions.create(userId, {
      bookId,
      type,
      amount,
      date,
      paymentMethodId,
      categoryId: type === 'INCOME' ? salary : food,
    } as CreateTransactionDto);

  const transfer = (dto: Omit<CreateTransferDto, 'date'>) =>
    services.transfers.create(userId, { date: now(), ...dto });

  const total = async (bookId: string) =>
    (
      await prisma.book.findUniqueOrThrow({ where: { id: bookId } })
    ).bookTotalAmount.toFixed(2);

  const balances = async (bookId: string) => {
    const list = await services.wallets.findAll(userId, { bookId });
    return {
      total: list.total,
      ...Object.fromEntries(list.wallets.map((w) => [w.name, w.balance])),
    };
  };

  const list = (bookId: string, walletId?: string) =>
    services.transactions.findAllByBook(
      userId,
      bookId,
      undefined,
      500,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      walletId,
    );

  it('saves each wallet kind, Other when none is given', async () => {
    const book = await newBook('Kinds');
    const city = await services.wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.city,
      kind: 'BANK',
    });
    const nagad = await services.wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.nagad,
    });
    expect([city.kind, nagad.kind]).toEqual(['BANK', 'OTHER']);

    await services.wallets.update(userId, nagad.id, { kind: 'MFS' });
    const listed = await services.wallets.findAll(userId, { bookId: book });
    expect(listed.wallets.map((wallet) => [wallet.name, wallet.kind])).toEqual([
      ['City Bank', 'BANK'],
      ['Nagad', 'MFS'],
    ]);
  });

  it('adds every kind of row up to the book total, wallet by wallet', async () => {
    const book = await newBook('Everyday');
    // History from before any wallet, all of it the main wallet's.
    await row(book, 'INCOME', '10000.00', method.city, monthsAgo(2));
    await row(book, 'EXPENSE', '300.00', method.bkash, monthsAgo(2));
    await prisma.$transaction(async (tx) => {
      await tx.transaction.create({
        data: {
          bookId: book,
          type: TransactionType.EXPENSE,
          amount: '50.00',
          date: monthsAgo(2),
        },
      });
      await services.balance.updateBookBalance(tx, book);
    });

    await services.wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.city,
    });
    await services.wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.bkash,
      openingBalance: '500.00',
    });
    await services.wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.nagad,
    });

    await services.loans.create(userId, {
      bookId: book,
      direction: 'BORROWED',
      personName: 'Alex',
      amount: '1000.00',
      date: today(),
      expectedPayoffDate: dayjs().add(1, 'month').format('YYYY-MM-DD'),
      paymentMethodId: method.city,
    });
    const dps = await services.dps.create(userId, {
      bookId: book,
      bankName: 'UCB',
      installmentAmount: '200.00',
      tenureMonths: 12,
      startDate: today(),
    });
    // A date-only payment on the day bKash was added lands in bKash.
    await services.dps.payInstallment(userId, dps.id, {
      amount: '200.00',
      date: today(),
      paymentMethodId: method.bkash,
    });
    await services.emergency.create(userId, {
      bookId: book,
      type: EmergencyEntryType.WITHDRAWAL,
      amount: '100.00',
      remark: 'Doctor',
      categoryId: food,
      paymentMethodId: method.nagad,
    });
    await row(book, 'EXPENSE', '40.00', method.bkash);
    await transfer({
      fromBookId: book,
      fromPaymentMethodId: method.city,
      toBookId: book,
      toPaymentMethodId: method.nagad,
      amount: '700.00',
      fee: '5.00',
    });

    // City: 10000 − 300 − 50 (old rows) + 1000 loan − 700 − 5 fee.
    // bKash: 500 opening − 200 DPS − 40. Nagad: −100 emergency + 700.
    expect(await balances(book)).toEqual({
      total: '10805.00',
      'City Bank': '9945.00',
      bKash: '260.00',
      Nagad: '600.00',
    });
    expect(await total(book)).toBe('10805.00');

    // Each wallet's own list holds exactly the rows behind its balance.
    const { wallets } = await services.wallets.findAll(userId, {
      bookId: book,
    });
    for (const wallet of wallets) {
      const rows = (await list(book, wallet.id)).data;
      expect([wallet.name, sumSigned(rows).toFixed(2)]).toEqual([
        wallet.name,
        wallet.balance,
      ]);
      expect(rows.every((r) => r.wallet?.id === wallet.id)).toBe(true);
    }

    // The book's list shows the inside transfer once, and its totals are income and spending only.
    const all = await list(book);
    expect(all.data.filter((r) => r.transfer)).toHaveLength(1);
    expect(new Prisma.Decimal(all.totalIncome).toFixed(2)).toBe('10000.00');
    expect(new Prisma.Decimal(all.totalExpense).toFixed(2)).toBe('495.00');
  });

  it('raises the book by exactly the opening balance, removes it at zero and keeps it out of insights', async () => {
    const book = await newBook('Opening');
    await services.wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.city,
    });
    const bkash = await services.wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.bkash,
      openingBalance: '500.00',
    });
    expect(await total(book)).toBe('500.00');

    const overview = await services.insights.getMonthlyOverview(userId, {
      bookId: book,
      ...thisMonth(),
    });
    expect(overview).toMatchObject({
      totalIncome: 0,
      totalExpense: 0,
      walletOpeningCashIn: 500,
      closingBalance: 500,
    });
    expect(
      await services.insights.getCategoryBreakdown(userId, {
        bookId: book,
        ...thisMonth(),
      }),
    ).toEqual([]);

    await services.wallets.update(userId, bkash.id, { openingBalance: '0' });
    expect(await total(book)).toBe('0.00');
    expect(
      await prisma.transaction.count({
        where: { bookId: book, type: TransactionType.OPENING_BALANCE },
      }),
    ).toBe(0);
  });

  describe('transfers', () => {
    let expense: string;
    let savings: string;

    beforeAll(async () => {
      expense = await newBook('Expense');
      savings = await newBook('Savings', BookType.ESCROW);
      await row(expense, 'INCOME', '5000.00', method.city, monthsAgo(1));
      for (const [bookId, paymentMethodId] of [
        [expense, method.city],
        [expense, method.bkash],
        [savings, method.city],
      ])
        await services.wallets.create(userId, { bookId, paymentMethodId });
    });

    const unallocated = async () =>
      (
        await prisma.allocationBatch.aggregate({
          where: { bookId: savings },
          _sum: { unallocatedAmount: true },
        })
      )._sum.unallocatedAmount?.toFixed(2) ?? '0.00';

    it('moves money inside a book without changing it, except by the fee', async () => {
      await transfer({
        fromBookId: expense,
        fromPaymentMethodId: method.city,
        toBookId: expense,
        toPaymentMethodId: method.bkash,
        amount: '1000.00',
        fee: '10.00',
      });
      expect(await balances(expense)).toEqual({
        total: '4990.00',
        'City Bank': '3990.00',
        bKash: '1000.00',
      });
      expect(await total(expense)).toBe('4990.00');
    });

    it('moves money across books, allocates it in ESCROW and reverses it all on delete', async () => {
      const allocated = await transfer({
        fromBookId: expense,
        fromPaymentMethodId: method.city,
        toBookId: savings,
        toPaymentMethodId: method.city,
        amount: '2000.00',
      });
      expect([await total(expense), await total(savings)]).toEqual([
        '2990.00',
        '2000.00',
      ]);
      expect(await unallocated()).toBe('2000.00');

      const kept = await transfer({
        fromBookId: expense,
        fromPaymentMethodId: method.city,
        toBookId: savings,
        toPaymentMethodId: method.city,
        amount: '500.00',
        autoAllocate: false,
      });
      expect(await total(savings)).toBe('2500.00');
      expect(await unallocated()).toBe('2000.00');

      // Leaving an ESCROW book uses its unallocated money, like an expense.
      const back = await transfer({
        fromBookId: savings,
        fromPaymentMethodId: method.city,
        toBookId: expense,
        toPaymentMethodId: method.city,
        amount: '300.00',
      });
      expect([await total(expense), await total(savings)]).toEqual([
        '2790.00',
        '2200.00',
      ]);
      expect(await unallocated()).toBe('1700.00');

      await services.transfers.remove(userId, back.id);
      expect(await unallocated()).toBe('2000.00');
      await services.transfers.remove(userId, allocated.id);
      expect(await unallocated()).toBe('0.00');
      await services.transfers.remove(userId, kept.id);
      expect([await total(expense), await total(savings)]).toEqual([
        '4990.00',
        '0.00',
      ]);
    });

    it('keeps transfers out of income, spending and categories, but in the cash balance', async () => {
      await transfer({
        fromBookId: expense,
        fromPaymentMethodId: method.city,
        toBookId: savings,
        toPaymentMethodId: method.city,
        amount: '400.00',
      });
      const month = { bookId: expense, ...thisMonth() };

      expect(
        await services.insights.getMonthlyOverview(userId, month),
      ).toMatchObject({
        totalIncome: 0,
        // Only the fee of the transfer inside the book is spending.
        totalExpense: 10,
        transferCashIn: 1000,
        transferCashOut: 1400,
        // The income came last month, before this month's transfers.
        openingBalance: 5000,
        closingBalance: 4590,
      });
      expect(
        (await services.insights.getCategoryBreakdown(userId, month)).map(
          (c: { name: string }) => c.name,
        ),
      ).toEqual(['Fees & charges']);
      const trend = await services.insights.getYearlyTrend(userId, {
        bookId: expense,
        year: dayjs().year(),
      });
      expect(trend[dayjs().month()]).toMatchObject({ income: 0, expense: 10 });

      const timeline = await services.cashFlow.getTimeline(userId, {
        bookId: expense,
        days: 3,
      });
      expect(timeline[0].balance).toBe(4590);
    });

    it('rejects what would break the books', async () => {
      const dollars = await newBook('Dollars', BookType.OPERATING, 'USD');
      await services.wallets.create(userId, {
        bookId: dollars,
        paymentMethodId: method.city,
      });
      await expect(
        transfer({
          fromBookId: expense,
          fromPaymentMethodId: method.city,
          toBookId: dollars,
          toPaymentMethodId: method.city,
          amount: '1.00',
        }),
      ).rejects.toThrow('same currency');

      const someoneElses = await newBook(
        'Not mine',
        BookType.OPERATING,
        'BDT',
        otherUserId,
      );
      await expect(
        transfer({
          fromBookId: expense,
          fromPaymentMethodId: method.city,
          toBookId: someoneElses,
          toPaymentMethodId: method.city,
          amount: '1.00',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);

      await expect(
        row(expense, 'EXPENSE', '1.00', method.bkash, monthsAgo(1)),
      ).rejects.toThrow("wasn't a wallet in this book yet");

      await expect(
        services.wallets.create(userId, {
          bookId: expense,
          paymentMethodId: method.bkash,
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      const leg = await prisma.transaction.findFirstOrThrow({
        where: { bookId: expense, type: TransactionType.TRANSFER_OUT },
      });
      await expect(
        services.transactions.update(userId, leg.id, { remark: 'x' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        services.transactions.remove(userId, leg.id),
      ).rejects.toBeInstanceOf(BadRequestException);

      // bKash holds money, so it can't be archived, and its method can't be deleted.
      const bkash = (
        await services.wallets.findAll(userId, { bookId: expense })
      ).wallets.find((w) => w.name === 'bKash')!;
      await expect(
        services.wallets.update(userId, bkash.id, { archived: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        services.methods.deleteUserPaymentMethod(userId, method.bkash),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('creates one transfer and one wallet for a client id sent twice at once', async () => {
      const id = randomUUID();
      const dto = {
        id,
        fromBookId: expense,
        fromPaymentMethodId: method.city,
        toBookId: expense,
        toPaymentMethodId: method.bkash,
        amount: '25.00',
      };
      const [first, second] = await Promise.all([transfer(dto), transfer(dto)]);
      expect([first.id, second.id]).toEqual([id, id]);
      expect(await prisma.transfer.count({ where: { id } })).toBe(1);
      expect(
        await prisma.transaction.count({ where: { transferId: id } }),
      ).toBe(2);

      const walletId = randomUUID();
      const book = await newBook('Retry');
      const wallet = {
        id: walletId,
        bookId: book,
        paymentMethodId: method.nagad,
      };
      const created = await Promise.all([
        services.wallets.create(userId, wallet),
        services.wallets.create(userId, wallet),
      ]);
      expect(created.map((w) => w.id)).toEqual([walletId, walletId]);
      expect(await prisma.bookWallet.count({ where: { bookId: book } })).toBe(
        1,
      );
    });
  });

  it('adds wallets by name with no payment method, and renames them in one book only', async () => {
    const methodsBefore = await prisma.paymentMethod.count();
    const expense = await newBook('Named');
    const other = await newBook('Other named');
    const city = await services.wallets.create(userId, {
      bookId: expense,
      name: 'City Bank',
      kind: 'BANK',
    });
    const pocket = await services.wallets.create(userId, {
      bookId: expense,
      name: 'Cash',
      kind: 'CASH',
      openingBalance: '300.00',
    });
    await services.wallets.create(userId, { bookId: other, name: 'Cash' });
    expect(await prisma.paymentMethod.count()).toBe(methodsBefore);
    expect([city.paymentMethodId, pocket.paymentMethodId]).toEqual([
      null,
      null,
    ]);
    expect(await balances(expense)).toEqual({
      total: '300.00',
      'City Bank': '0.00',
      Cash: '300.00',
    });

    await expect(
      services.wallets.create(userId, { bookId: expense, name: 'city bank' }),
    ).rejects.toBeInstanceOf(ConflictException);

    await services.wallets.update(userId, pocket.id, { name: 'Pocket cash' });
    expect(
      (await services.wallets.findAll(userId, { bookId: expense })).wallets.map(
        (wallet) => wallet.name,
      ),
    ).toEqual(['City Bank', 'Pocket cash']);
    expect(
      (await services.wallets.findAll(userId, { bookId: other })).wallets.map(
        (wallet) => wallet.name,
      ),
    ).toEqual(['Cash']);
    await expect(
      services.wallets.update(userId, pocket.id, { name: 'CITY BANK' }),
    ).rejects.toBeInstanceOf(ConflictException);

    // The main wallet stays while the book has rows, even once it is the last wallet.
    await services.wallets.remove(userId, pocket.id);
    await prisma.transaction.create({
      data: {
        bookId: expense,
        type: TransactionType.EXPENSE,
        amount: '40.00',
        date: new Date(),
      },
    });
    await expect(services.wallets.remove(userId, city.id)).rejects.toThrow(
      'The main wallet holds this book’s transactions',
    );
    await prisma.transaction.deleteMany({ where: { bookId: expense } });
    await services.wallets.remove(userId, city.id);
    expect(await prisma.bookWallet.count({ where: { bookId: expense } })).toBe(
      0,
    );
  });

  it('creates a book with its main wallet and opening balance, or nothing at all', async () => {
    const created = await services.books.create({
      name: 'New Expense',
      userId,
      mainWallet: {
        name: 'City Bank',
        kind: 'BANK',
        openingBalance: '50000.00',
      },
    });
    expect(await total(created.id)).toBe('50000.00');
    expect(await balances(created.id)).toEqual({
      total: '50000.00',
      'City Bank': '50000.00',
    });
    const [main] = (
      await services.wallets.findAll(userId, { bookId: created.id })
    ).wallets;
    expect(main).toMatchObject({ isMain: true, isDefault: true, kind: 'BANK' });
    // The money already in the account is not this month's income.
    expect(
      await services.insights.getMonthlyOverview(userId, {
        bookId: created.id,
        ...thisMonth(),
      }),
    ).toMatchObject({ totalIncome: 0, closingBalance: 50000 });

    // The wallet fails in the database (an unknown kind): the book is not kept either.
    const booksBefore = await prisma.book.count({ where: { userId } });
    await expect(
      services.books.create({
        name: 'Broken',
        userId,
        mainWallet: { name: 'Nowhere', kind: 'NOPE' as never },
      }),
    ).rejects.toThrow();
    expect(await prisma.book.count({ where: { userId } })).toBe(booksBefore);
  });
});
