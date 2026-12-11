import { BadRequestException } from '@nestjs/common';
import { BookType, Prisma, TransactionType } from '@prisma/client';
import { randomUUID } from 'node:crypto';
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
import { CreateTransactionDto } from '../transaction/dto/create-transaction.dto';
import { TransactionService } from '../transaction/transaction.service';
import { TransferService } from '../transfer/transfer.service';
import { WalletService } from '../wallet/wallet.service';
import {
  CreateEmergencyFundsDto,
  EmergencyEntryKind,
  EmergencyEntryType,
} from './dto/create-emergency-fund.dto';
import { EmergencyService } from './emergency-funds.service';

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
describeWithDatabase('Emergency entries as transfers on PostgreSQL', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let wallets: WalletService;
  let transactions: TransactionService;
  let transfers: TransferService;
  let emergency: EmergencyService;
  let userId: string;
  let medical: string;
  let salary: string;

  beforeAll(async () => {
    database = await createTestDatabase(
      testDatabaseUrl!,
      'emergency_transfer_test',
    );
    prisma = database.prisma;
    const balance = new BalanceService();
    const allocation = new AllocationService(prisma);
    wallets = new WalletService(prisma, balance);
    transactions = new TransactionService(prisma, balance, allocation);
    transfers = new TransferService(prisma, balance, allocation);
    emergency = new EmergencyService(prisma, balance, transfers);
    await seedSystemRows(prisma);
    userId = (
      await prisma.user.create({
        data: {
          firstName: 'Emergency',
          lastName: 'Test',
          email: `emergency-${randomUUID()}@example.invalid`,
          password: 'unused',
        },
      })
    ).id;
    medical = (
      await prisma.category.create({ data: { name: 'Medical', userId } })
    ).id;
    salary = (
      await prisma.category.create({
        data: { name: 'Salary', userId, isIncome: true },
      })
    ).id;
  }, 60_000);

  afterAll(() => database?.drop());

  /**
   * The user's setup: UCB tracker (savings) holds only UCB, with ৳1,50,000; Expense holds City
   * Bank (৳50,000) and Cash (৳500).
   */
  async function setUp() {
    const book = (name: string, type: BookType) =>
      prisma.book.create({
        data: {
          name: `${name} ${randomUUID()}`,
          type,
          currency: 'BDT',
          userId,
        },
      });
    const ucbTracker = await book('UCB tracker', BookType.ESCROW);
    const expense = await book('Expense', BookType.OPERATING);
    const ucb = await wallets.create(userId, {
      bookId: ucbTracker.id,
      name: 'UCB',
      kind: 'BANK',
    });
    const city = await wallets.create(userId, {
      bookId: expense.id,
      name: 'City Bank',
      kind: 'BANK',
    });
    const cash = await wallets.create(userId, {
      bookId: expense.id,
      name: 'Cash',
      kind: 'CASH',
      openingBalance: '500.00',
    });
    const income = (bookId: string, walletId: string, amount: string) =>
      transactions.create(userId, {
        bookId,
        walletId,
        type: 'INCOME',
        amount,
        date: new Date().toISOString(),
        categoryId: salary,
      } as CreateTransactionDto);
    await income(ucbTracker.id, ucb.id, '150000.00');
    await income(expense.id, city.id, '50000.00');
    return { ucbTracker: ucbTracker.id, expense: expense.id, ucb, city, cash };
  }

  const balances = async (bookId: string) => {
    const list = await wallets.findAll(userId, { bookId });
    return {
      total: list.total,
      ...Object.fromEntries(list.wallets.map((w) => [w.name, w.balance])),
    };
  };
  const owed = async (bookId: string) =>
    (await emergency.getSummary(userId, bookId)).netOwed;
  const unallocated = async (bookId: string) =>
    (
      await prisma.allocationBatch.aggregate({
        where: { bookId },
        _sum: { unallocatedAmount: true },
      })
    )._sum.unallocatedAmount?.toFixed(2) ?? '0.00';
  /** Income and expense rows: a transfer entry must leave none. */
  const incomeAndSpending = (bookId: string) =>
    prisma.transaction.findMany({
      where: {
        bookId,
        type: { in: [TransactionType.INCOME, TransactionType.EXPENSE] },
        emergencyFundId: { not: null },
      },
    });

  const withdraw = (
    setup: Awaited<ReturnType<typeof setUp>>,
    extra: Partial<CreateEmergencyFundsDto> = {},
  ) =>
    emergency.create(userId, {
      bookId: setup.ucbTracker,
      type: EmergencyEntryType.WITHDRAWAL,
      kind: EmergencyEntryKind.TRANSFER,
      amount: '10000.00',
      remark: 'ATM for the hospital',
      walletId: setup.ucb.id,
      transferToWalletId: setup.cash.id,
      date: new Date().toISOString(),
      ...extra,
    });

  it('takes cash out of savings as a transfer that is owed back at once', async () => {
    const setup = await setUp();
    const entry = await withdraw(setup, { fee: '15.00' });

    expect(entry).toMatchObject({
      type: 'WITHDRAWAL',
      kind: 'TRANSFER',
      amount: '10000.00',
      remark: 'ATM for the hospital',
      category: null,
      walletId: null,
      transfer: {
        from: { walletName: 'UCB' },
        to: { bookId: setup.expense, walletName: 'Cash' },
        amount: '10000.00',
        fee: '15.00',
        emergency: { id: entry.id, type: 'WITHDRAWAL', amount: '10000.00' },
      },
    });
    // UCB drops by the amount and the fee; Cash gets the amount.
    expect(await balances(setup.ucbTracker)).toEqual({
      total: '139985.00',
      UCB: '139985.00',
    });
    expect(await balances(setup.expense)).toEqual({
      total: '60500.00',
      'City Bank': '50000.00',
      Cash: '10500.00',
    });
    expect(await owed(setup.ucbTracker)).toBe('10000.00');
    // Borrowed, not spent: only the fee used UCB tracker's unallocated money.
    expect(await unallocated(setup.ucbTracker)).toBe('149985.00');
    // Never income or spending, in either book.
    expect(await incomeAndSpending(setup.ucbTracker)).toEqual([]);
    expect(await incomeAndSpending(setup.expense)).toEqual([]);
    // The transfer knows its entry.
    expect(
      (await transfers.findOne(userId, entry.transfer!.id)).emergency,
    ).toEqual({ id: entry.id, type: 'WITHDRAWAL', amount: '10000.00' });
    // And the list shows it the same way.
    const listed = await emergency.findAllByBook(userId, setup.ucbTracker);
    expect(listed.data).toEqual([
      expect.objectContaining({ id: entry.id, kind: 'TRANSFER' }),
    ]);
  });

  it('puts money back from another book as a transfer, at most what is owed', async () => {
    const setup = await setUp();
    await withdraw(setup);
    const repay = (amount: string) =>
      emergency.create(userId, {
        bookId: setup.ucbTracker,
        type: EmergencyEntryType.REPAYMENT,
        kind: EmergencyEntryKind.TRANSFER,
        amount,
        remark: 'Paying back',
        walletId: setup.ucb.id,
        transferFromWalletId: setup.city.id,
        date: new Date().toISOString(),
      });

    await expect(repay('10000.01')).rejects.toThrow(
      'exceeds outstanding amount of 10000.00',
    );
    const entry = await repay('4000.00');

    expect(entry).toMatchObject({
      type: 'REPAYMENT',
      kind: 'TRANSFER',
      amount: '4000.00',
      remark: 'Paying back',
      category: { name: 'Emergency repayment' },
      transfer: {
        from: { walletName: 'City Bank' },
        to: { walletName: 'UCB' },
        emergency: { id: entry.id, type: 'REPAYMENT' },
      },
    });
    expect(await owed(setup.ucbTracker)).toBe('6000.00');
    expect(await balances(setup.ucbTracker)).toEqual({
      total: '144000.00',
      UCB: '144000.00',
    });
    expect(await balances(setup.expense)).toMatchObject({
      'City Bank': '46000.00',
    });
    expect(await incomeAndSpending(setup.ucbTracker)).toEqual([]);
  });

  it('refuses a wallet in the same book, and fields of the other kind', async () => {
    const setup = await setUp();
    const savingsCash = await wallets.create(userId, {
      bookId: setup.ucbTracker,
      name: 'Savings cash',
      kind: 'CASH',
    });
    await expect(
      withdraw(setup, { transferToWalletId: savingsCash.id }),
    ).rejects.toThrow('Pick a wallet in another book');
    await expect(withdraw(setup, { categoryId: medical })).rejects.toThrow(
      'A transfer has no category',
    );
    await expect(
      emergency.create(userId, {
        bookId: setup.ucbTracker,
        type: EmergencyEntryType.WITHDRAWAL,
        amount: '100.00',
        remark: 'Doctor',
        categoryId: medical,
        walletId: setup.ucb.id,
        transferToWalletId: setup.cash.id,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await owed(setup.ucbTracker)).toBe('0.00');
  });

  it('deleting the entry deletes its transfer, and the other way round', async () => {
    const setup = await setUp();
    const before = {
      ucbTracker: await balances(setup.ucbTracker),
      expense: await balances(setup.expense),
      unallocated: await unallocated(setup.ucbTracker),
    };

    const first = await withdraw(setup, { fee: '15.00' });
    await emergency.remove(userId, first.id);
    expect(
      await prisma.transfer.count({ where: { id: first.transfer!.id } }),
    ).toBe(0);
    expect(await owed(setup.ucbTracker)).toBe('0.00');
    expect(await balances(setup.ucbTracker)).toEqual(before.ucbTracker);
    expect(await balances(setup.expense)).toEqual(before.expense);
    expect(await unallocated(setup.ucbTracker)).toBe(before.unallocated);

    const second = await withdraw(setup);
    await transfers.remove(userId, second.transfer!.id);
    expect(await prisma.emergencyFund.count({ where: { id: second.id } })).toBe(
      0,
    );
    expect(await owed(setup.ucbTracker)).toBe('0.00');
    expect(await balances(setup.expense)).toEqual(before.expense);

    // A repayment goes with its transfer too.
    await withdraw(setup);
    const repayment = await emergency.create(userId, {
      bookId: setup.ucbTracker,
      type: EmergencyEntryType.REPAYMENT,
      kind: EmergencyEntryKind.TRANSFER,
      amount: '10000.00',
      remark: 'Paying back',
      walletId: setup.ucb.id,
      transferFromWalletId: setup.city.id,
      date: new Date().toISOString(),
    });
    expect(await owed(setup.ucbTracker)).toBe('0.00');
    await emergency.remove(userId, repayment.id);
    expect(
      await prisma.transfer.count({ where: { id: repayment.transfer!.id } }),
    ).toBe(0);
    expect(await owed(setup.ucbTracker)).toBe('10000.00');
    expect(await balances(setup.expense)).toMatchObject({
      'City Bank': '50000.00',
    });
  });

  it('keeps cash entries as they were', async () => {
    const setup = await setUp();
    const entry = await emergency.create(userId, {
      bookId: setup.ucbTracker,
      type: EmergencyEntryType.WITHDRAWAL,
      amount: '2000.00',
      remark: 'Hospital, paid by card',
      categoryId: medical,
      walletId: setup.ucb.id,
    });
    expect(entry).toMatchObject({
      kind: 'CASH',
      category: { id: medical },
      transfer: null,
    });
    const rows = await incomeAndSpending(setup.ucbTracker);
    expect(rows.map((row) => [row.type, row.amount.toFixed(2)])).toEqual([
      ['EXPENSE', '2000.00'],
    ]);
    expect(await owed(setup.ucbTracker)).toBe('2000.00');
    expect(
      new Prisma.Decimal(await unallocated(setup.ucbTracker)).toFixed(2),
    ).toBe('150000.00');
  });

  it("deleting a cash entry's row from Transactions deletes the entry too", async () => {
    const setup = await setUp();
    const cash = (
      type: EmergencyEntryType,
      amount: string,
      categoryId: string,
    ) =>
      emergency.create(userId, {
        bookId: setup.ucbTracker,
        type,
        amount,
        remark: 'Hospital',
        categoryId,
        walletId: setup.ucb.id,
      });
    const withdrawal = await cash(
      EmergencyEntryType.WITHDRAWAL,
      '2000.00',
      medical,
    );
    const repayment = await cash(
      EmergencyEntryType.REPAYMENT,
      '500.00',
      salary,
    );
    expect(await owed(setup.ucbTracker)).toBe('1500.00');
    const rowOf = async (entryId: string) =>
      (
        await prisma.transaction.findFirstOrThrow({
          where: { emergencyFundId: entryId },
        })
      ).id;

    await transactions.remove(userId, await rowOf(repayment.id));
    expect(await owed(setup.ucbTracker)).toBe('2000.00');
    await transactions.remove(userId, await rowOf(withdrawal.id));
    expect(await owed(setup.ucbTracker)).toBe('0.00');
    expect(
      await prisma.emergencyFund.count({ where: { bookId: setup.ucbTracker } }),
    ).toBe(0);
    expect(await balances(setup.ucbTracker)).toMatchObject({
      UCB: '150000.00',
    });
  });
});
