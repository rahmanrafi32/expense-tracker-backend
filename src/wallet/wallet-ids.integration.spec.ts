import { randomUUID } from 'node:crypto';
import dayjs from 'dayjs';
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
import { EmergencyEntryType } from '../emergency-funds/dto/create-emergency-fund.dto';
import { EmergencyService } from '../emergency-funds/emergency-funds.service';
import { LoansService } from '../loans/loans.service';
import { RecurringExpenseService } from '../recurring-expense/recurring-expense.service';
import { CreateTransactionDto } from '../transaction/dto/create-transaction.dto';
import { TransactionService } from '../transaction/transaction.service';
import { TransferService } from '../transfer/transfer.service';
import { WalletService } from './wallet.service';

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
describeWithDatabase('Money recorded by wallet id (B26–B28)', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let books: BookService;
  let wallets: WalletService;
  let transactions: TransactionService;
  let transfers: TransferService;
  let emergency: EmergencyService;
  let loans: LoansService;
  let bills: RecurringExpenseService;
  let userId: string;
  let food: string;
  let salary: string;

  const now = () => new Date().toISOString();

  /** A new book with its main wallet, both created by name only (no payment methods). */
  const newBook = async (name: string) => {
    const book = await books.create(userId, {
      name,
      currency: 'BDT',
      mainWallet: {
        name: 'City Bank',
        kind: 'BANK',
        openingBalance: '1000.00',
      },
    } as CreateBookDto);
    const main = await prisma.bookWallet.findFirstOrThrow({
      where: { bookId: book.id, isMain: true },
    });
    return { bookId: book.id, mainId: main.id };
  };

  const balances = async (bookId: string) =>
    Object.fromEntries(
      (await wallets.findAll(userId, { bookId })).wallets.map((wallet) => [
        wallet.name,
        wallet.balance,
      ]),
    );

  const bookTotal = async (bookId: string) =>
    (
      await prisma.book.findUniqueOrThrow({ where: { id: bookId } })
    ).bookTotalAmount.toFixed(2);

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl!, 'wallet_ids_test');
    prisma = database.prisma;
    const balance = new BalanceService();
    const allocation = new AllocationService(prisma);
    books = new BookService(prisma, balance);
    wallets = new WalletService(prisma, balance);
    transactions = new TransactionService(prisma, balance, allocation);
    transfers = new TransferService(prisma, balance, allocation);
    emergency = new EmergencyService(prisma, balance, transfers);
    loans = new LoansService(prisma, balance, allocation);
    bills = new RecurringExpenseService(prisma, balance, allocation, transfers);
    await seedSystemRows(prisma);
    userId = (
      await prisma.user.create({
        data: {
          firstName: 'ids',
          lastName: 'Test',
          email: `ids-${randomUUID()}@example.invalid`,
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

  it('records every kind of money in wallets that have no payment method', async () => {
    const { bookId, mainId } = await newBook('Expense');
    const bkash = await wallets.create(userId, {
      bookId,
      name: 'bKash',
      kind: 'MFS',
      openingBalance: '500.00',
    });
    expect(bkash.paymentMethodId).toBeNull();

    // A transaction in each wallet: the main wallet's row has no wallet id, like every one.
    const lunch = await transactions.create(userId, {
      bookId,
      type: 'EXPENSE',
      amount: '120.00',
      date: now(),
      categoryId: food,
      walletId: bkash.id,
    } as CreateTransactionDto);
    const pay = await transactions.create(userId, {
      bookId,
      type: 'INCOME',
      amount: '3000.00',
      date: now(),
      categoryId: salary,
      walletId: mainId,
    } as CreateTransactionDto);
    expect(lunch).toMatchObject({ walletId: bkash.id, paymentMethodId: null });
    expect(pay).toMatchObject({ walletId: null, paymentMethodId: null });

    // A transfer between them, with a fee from the source wallet.
    const transfer = await transfers.create(userId, {
      fromBookId: bookId,
      fromWalletId: mainId,
      toBookId: bookId,
      toWalletId: bkash.id,
      amount: '200.00',
      fee: '5.00',
      date: now(),
    });
    expect(transfer).toMatchObject({
      from: {
        walletId: mainId,
        walletName: 'City Bank',
        paymentMethodId: null,
      },
      to: { walletId: bkash.id, walletName: 'bKash', paymentMethodId: null },
    });

    // A loan given from bKash, an emergency withdrawal and a bill paid from it.
    await loans.create(userId, {
      bookId,
      direction: 'LENT',
      personName: 'Rafi',
      amount: '50.00',
      date: dayjs().format('YYYY-MM-DD'),
      postedAt: now(),
      expectedPayoffDate: dayjs().add(1, 'month').format('YYYY-MM-DD'),
      walletId: bkash.id,
    });
    const doctor = await emergency.create(userId, {
      bookId,
      type: EmergencyEntryType.WITHDRAWAL,
      amount: '30.00',
      remark: 'Doctor',
      categoryId: food,
      walletId: bkash.id,
    });
    expect(doctor).toMatchObject({ walletId: bkash.id, paymentMethod: null });
    const internet = await bills.create(userId, {
      bookId,
      name: 'Internet',
      amount: '100.00',
      frequency: 'MONTHLY',
      nextDueDate: dayjs().add(3, 'day').toDate(),
      categoryId: food,
      walletId: bkash.id,
    });
    await bills.markPaid(userId, internet.id);

    // City Bank: 1000 + 3000 − 200 − 5 fee. bKash: 500 − 120 + 200 − 50 − 30 − 100.
    expect(await balances(bookId)).toEqual({
      'City Bank': '3795.00',
      bKash: '400.00',
    });
    expect(await bookTotal(bookId)).toBe('4195.00');
  });

  it('moves a row to another wallet by id and back to the main wallet', async () => {
    const { bookId, mainId } = await newBook('Moves');
    const cash = await wallets.create(userId, {
      bookId,
      name: 'Cash',
      kind: 'CASH',
    });
    const row = await transactions.create(userId, {
      bookId,
      type: 'EXPENSE',
      amount: '40.00',
      date: now(),
      categoryId: food,
      walletId: mainId,
    } as CreateTransactionDto);

    await transactions.update(userId, row.id, { walletId: cash.id });
    expect(await balances(bookId)).toEqual({
      'City Bank': '1000.00',
      Cash: '-40.00',
    });
    await transactions.update(userId, row.id, { walletId: mainId });
    expect(
      await prisma.transaction.findUniqueOrThrow({ where: { id: row.id } }),
    ).toMatchObject({ walletId: null });
  });

  it('refuses a wallet of another book', async () => {
    const first = await newBook('First');
    const second = await newBook('Second');
    await expect(
      transactions.create(userId, {
        bookId: first.bookId,
        type: 'EXPENSE',
        amount: '10.00',
        date: now(),
        categoryId: food,
        walletId: second.mainId,
      } as CreateTransactionDto),
    ).rejects.toThrow("That wallet isn't in this book");
  });

  it('keeps the wallet name on transfers once the other book is deleted', async () => {
    const from = await newBook('Salary');
    const to = await newBook('Savings');
    await transfers.create(userId, {
      fromBookId: from.bookId,
      fromWalletId: from.mainId,
      toBookId: to.bookId,
      toWalletId: to.mainId,
      amount: '100.00',
      date: now(),
      autoAllocate: false,
    });
    await prisma.bookWallet.update({
      where: { id: from.mainId },
      data: { name: 'Salary account' },
    });
    await books.remove(from.bookId, userId);

    const leg = await prisma.transfer.findFirstOrThrow({
      where: { toBookId: to.bookId },
    });
    expect(leg).toMatchObject({
      fromBookId: null,
      fromWalletId: null,
      deletedFromBookName: 'Salary',
      deletedFromWalletName: 'Salary account',
    });
  });
});
