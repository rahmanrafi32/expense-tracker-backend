import { BookType, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import dayjs from 'dayjs';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import {
  createTestDatabase,
  describeWithDatabase,
  seedSystemRows,
  TestDatabase,
  testDatabaseUrl,
} from '../database/test-database.test-helper';
import { EmergencyEntryType } from '../emergency-funds/dto/create-emergency-fund.dto';
import { EmergencyService } from '../emergency-funds/emergency-funds.service';
import { CreateTransactionDto } from '../transaction/dto/create-transaction.dto';
import { TransactionService } from '../transaction/transaction.service';
import { TransferService } from '../transfer/transfer.service';
import { sumSigned } from '../utils/transaction-sign';
import { WalletService } from './wallet.service';

/** The statements of the migration that puts existing rows in their wallets. */
function fillStatements(): string[] {
  const sql = readFileSync(
    resolve(
      'src/prisma/migrations/20261203150100_fill_wallet_rows/migration.sql',
    ),
    'utf8',
  );
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
describeWithDatabase('Filling wallet ids into existing rows (B23)', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let balance: BalanceService;
  let wallets: WalletService;
  let transactions: TransactionService;
  let transfers: TransferService;
  let emergency: EmergencyService;
  let userId: string;
  const method = { city: '', bkash: '', nagad: '', ucb: '', cash: '' };
  let food: string;
  let salary: string;

  const now = () => new Date().toISOString();
  const monthsAgo = (months: number) =>
    dayjs().subtract(months, 'month').toISOString();

  const fill = async () => {
    for (const statement of fillStatements())
      await prisma.$executeRawUnsafe(statement);
  };

  const newBook = async (name: string, type: BookType = BookType.OPERATING) =>
    (
      await prisma.book.create({
        data: { name, type, currency: 'BDT', userId },
      })
    ).id;

  const row = (
    bookId: string,
    type: 'INCOME' | 'EXPENSE',
    amount: string,
    paymentMethodId: string | undefined,
    date = now(),
  ) =>
    transactions.create(userId, {
      bookId,
      type,
      amount,
      date,
      paymentMethodId,
      categoryId: type === 'INCOME' ? salary : food,
    } as CreateTransactionDto);

  /** Each wallet's balance as the service reports it, from the wallets rows were saved in. */
  const savedBalances = async (bookId: string) =>
    Object.fromEntries(
      (await wallets.findAll(userId, { bookId })).wallets.map((wallet) => [
        wallet.id,
        wallet.balance,
      ]),
    );

  /** Each wallet's balance by the new rule: the row's wallet, or the main wallet when null. */
  const balancesByWalletId = async (bookId: string) => {
    const bookWallets = await prisma.bookWallet.findMany({
      where: { bookId, archivedAt: null },
    });
    const main = bookWallets.find((wallet) => wallet.isMain)!;
    const rows = await prisma.transaction.findMany({
      where: { bookId },
      select: { walletId: true, type: true, amount: true },
    });
    return Object.fromEntries(
      bookWallets.map((wallet) => [
        wallet.id,
        sumSigned(
          rows.filter((r) => (r.walletId ?? main.id) === wallet.id),
        ).toFixed(2),
      ]),
    );
  };

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl!, 'wallet_fill_test');
    prisma = database.prisma;
    balance = new BalanceService();
    const allocation = new AllocationService(prisma);
    wallets = new WalletService(prisma, balance);
    transactions = new TransactionService(prisma, balance, allocation);
    transfers = new TransferService(prisma, balance, allocation);
    emergency = new EmergencyService(prisma, balance, transfers);
    await seedSystemRows(prisma);
    userId = (
      await prisma.user.create({
        data: {
          firstName: 'fill',
          lastName: 'Test',
          email: `fill-${randomUUID()}@example.invalid`,
          password: 'unused',
        },
      })
    ).id;
    for (const [key, name] of [
      ['city', 'City Bank'],
      ['bkash', 'bKash'],
      ['nagad', 'Nagad'],
      ['ucb', 'UCB'],
      ['cash', 'Pocket cash'],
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

  it('keeps every wallet balance and fills transfers, emergency entries and bills', async () => {
    const expense = await newBook('Expense');
    const savings = await newBook('UCB tracker', BookType.ESCROW);

    // History from before wallets: any method, or none, is the main wallet's.
    await row(expense, 'INCOME', '50000.00', method.city, monthsAgo(3));
    await row(expense, 'EXPENSE', '800.00', method.bkash, monthsAgo(2));
    await row(expense, 'EXPENSE', '120.00', undefined, monthsAgo(2));
    await row(savings, 'INCOME', '9000.00', method.ucb, monthsAgo(2));

    await wallets.create(userId, {
      bookId: expense,
      paymentMethodId: method.city,
      kind: 'BANK',
    });
    const bkash = await wallets.create(userId, {
      bookId: expense,
      paymentMethodId: method.bkash,
      kind: 'MFS',
      openingBalance: '500.00',
    });
    const nagad = await wallets.create(userId, {
      bookId: expense,
      paymentMethodId: method.nagad,
      kind: 'MFS',
    });
    const ucb = await wallets.create(userId, {
      bookId: savings,
      paymentMethodId: method.ucb,
      kind: 'BANK',
    });

    // After wallets: rows in bKash, rows in the main wallet, transfers and an emergency entry.
    const groceries = await row(expense, 'EXPENSE', '300.00', method.bkash);
    await row(expense, 'INCOME', '40000.00', method.city);
    await transfers.create(userId, {
      fromBookId: expense,
      fromPaymentMethodId: method.city,
      toBookId: expense,
      toPaymentMethodId: method.nagad,
      amount: '2000.00',
      fee: '10.00',
      date: now(),
    });
    await transfers.create(userId, {
      fromBookId: expense,
      fromPaymentMethodId: method.bkash,
      toBookId: savings,
      toPaymentMethodId: method.ucb,
      amount: '100.00',
      date: now(),
      autoAllocate: false,
    });
    const doctor = await emergency.create(userId, {
      bookId: expense,
      type: EmergencyEntryType.WITHDRAWAL,
      amount: '250.00',
      remark: 'Doctor',
      categoryId: food,
      paymentMethodId: method.nagad,
    });
    const internet = await prisma.reccuringExpenses.create({
      data: {
        bookId: expense,
        name: 'Internet',
        amount: '1000.00',
        frequency: 'MONTHLY',
        nextDueDate: dayjs().add(1, 'month').toDate(),
        paymentMethodId: method.bkash,
        categoryId: food,
      },
    });
    const rent = await prisma.reccuringExpenses.create({
      data: {
        bookId: expense,
        name: 'Rent',
        amount: '15000.00',
        frequency: 'MONTHLY',
        nextDueDate: dayjs().add(1, 'month').toDate(),
        paymentMethodId: method.city,
        categoryId: food,
      },
    });

    const before = {
      expense: await savedBalances(expense),
      savings: await savedBalances(savings),
    };

    // Rows are now saved with their wallet (by the payment-method rule, until forms send a
    // wallet). Forget every wallet id, as in data from before the migration, and fill them
    // again: the migration must put every row back where it was saved.
    await prisma.transaction.updateMany({ data: { walletId: null } });
    await prisma.transfer.updateMany({
      data: { fromWalletId: null, toWalletId: null },
    });
    await prisma.emergencyFund.updateMany({ data: { walletId: null } });
    await prisma.reccuringExpenses.updateMany({ data: { walletId: null } });

    await fill();

    expect(await balancesByWalletId(expense)).toEqual(before.expense);
    expect(await balancesByWalletId(savings)).toEqual(before.savings);
    expect(await savedBalances(expense)).toEqual(before.expense);
    // Spot check against the numbers: 500 opening − 300 groceries − 100 sent to UCB.
    expect(before.expense[bkash.id]).toBe('100.00');

    // Only rows of non-main wallets are set; history and main-wallet rows stay null.
    const groceriesRow = await prisma.transaction.findUniqueOrThrow({
      where: { id: groceries.id },
    });
    expect(groceriesRow.walletId).toBe(bkash.id);
    expect(
      await prisma.transaction.count({
        where: { bookId: expense, walletId: null, date: { lt: monthsAgo(1) } },
      }),
    ).toBe(3);

    // Both sides of each transfer name their wallet, main wallets included.
    const main = await prisma.bookWallet.findFirstOrThrow({
      where: { bookId: expense, isMain: true },
    });
    const sides = await prisma.transfer.findMany({
      select: { fromWalletId: true, toWalletId: true, amount: true },
      orderBy: { amount: 'desc' },
    });
    expect(sides).toEqual([
      {
        fromWalletId: main.id,
        toWalletId: nagad.id,
        amount: new Prisma.Decimal('2000'),
      },
      {
        fromWalletId: bkash.id,
        toWalletId: ucb.id,
        amount: new Prisma.Decimal('100'),
      },
    ]);

    const entry = await prisma.emergencyFund.findUniqueOrThrow({
      where: { id: doctor.id },
    });
    expect(entry.walletId).toBe(nagad.id);

    const bills = await prisma.reccuringExpenses.findMany({
      where: { id: { in: [internet.id, rent.id] } },
      select: { name: true, walletId: true },
      orderBy: { name: 'asc' },
    });
    expect(bills).toEqual([
      { name: 'Internet', walletId: bkash.id },
      { name: 'Rent', walletId: null },
    ]);

    // Running it again changes nothing.
    const snapshot = await prisma.transaction.findMany({
      select: { id: true, walletId: true },
      orderBy: { id: 'asc' },
    });
    await fill();
    expect(
      await prisma.transaction.findMany({
        select: { id: true, walletId: true },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(snapshot);
  });

  it('copies the payment method name into new wallets', async () => {
    const book = await newBook('Names');
    const wallet = await wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.cash,
      kind: 'CASH',
    });
    const stored = await prisma.bookWallet.findUniqueOrThrow({
      where: { id: wallet.id },
    });
    expect(stored.name).toBe('Pocket cash');
  });

  it('still deletes a wallet with only its opening row, and a whole book, once rows name wallets', async () => {
    const book = await newBook('Trip');
    await wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.city,
    });
    const spare = await wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.nagad,
      openingBalance: '75.00',
    });
    const bkash = await wallets.create(userId, {
      bookId: book,
      paymentMethodId: method.bkash,
    });
    await row(book, 'EXPENSE', '20.00', method.bkash);
    await fill();
    expect(
      await prisma.transaction.count({ where: { walletId: spare.id } }),
    ).toBe(1);

    await wallets.remove(userId, spare.id);
    expect(
      (
        await prisma.book.findUniqueOrThrow({ where: { id: book } })
      ).bookTotalAmount.toFixed(2),
    ).toBe('-20.00');

    expect(
      await prisma.transaction.count({ where: { walletId: bkash.id } }),
    ).toBe(1);
    await prisma.book.delete({ where: { id: book } });
    expect(await prisma.transaction.count({ where: { bookId: book } })).toBe(0);
  });
});
