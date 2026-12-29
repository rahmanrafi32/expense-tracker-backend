import { Prisma, TransactionType } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import {
  createTestDatabase,
  describeWithDatabase,
  TestDatabase,
  testDatabaseUrl,
} from '../database/test-database.test-helper';
import { TransactionService } from './transaction.service';

// Explicit opt-in only (TEST_DATABASE_URL). Each run creates and drops its own isolated schema.
describeWithDatabase('GET /transactions labels on PostgreSQL', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let service: TransactionService;
  let userId: string;
  let expense: string;
  let savings: string;
  let cityId: string;
  let ucbId: string;
  let day = 0;

  type RowData = Omit<
    Prisma.TransactionUncheckedCreateInput,
    'bookId' | 'date'
  > & { bookId?: string };

  /** Adds a row, each one a day after the one before. */
  const row = (data: RowData) =>
    prisma.transaction.create({
      data: {
        bookId: expense,
        date: new Date(Date.UTC(2026, 0, ++day)),
        ...data,
      },
    });

  /** The row as the list returns it. */
  const listed = async (id: string, bookId = expense) => {
    const { data } = await service.findAllByBook(userId, bookId, undefined, 50);
    return data.find((item) => item.id === id)!;
  };

  /** A transfer from the everyday book to the savings book, with both of its rows. */
  const transferToSavings = async (fee = '0') => {
    const transfer = await prisma.transfer.create({
      data: {
        userId,
        fromBookId: expense,
        toBookId: savings,
        fromWalletId: cityId,
        toWalletId: ucbId,
        amount: '1000',
        fee,
        date: new Date(),
      },
    });
    const leg = (type: TransactionType, bookId: string) =>
      row({ bookId, type, amount: '1000', transferId: transfer.id });
    return {
      transfer,
      out: await leg('TRANSFER_OUT', expense),
      into: await leg('TRANSFER_IN', savings),
    };
  };

  const premium = (name: string) =>
    prisma.premium.create({
      data: {
        bookId: expense,
        name,
        amount: '1000',
        frequency: 'MONTHLY',
        firstDueDate: new Date('2026-01-01'),
        totalPremiums: 12,
      },
    });
  const paidBy = (premiumId: string, transactionId: string) =>
    prisma.premiumPayment.create({
      data: {
        premiumId,
        transactionId,
        amount: '1000',
        date: new Date(),
        source: 'RECORDED',
      },
    });

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl!, 'labels_test');
    prisma = database.prisma;
    service = new TransactionService(
      prisma,
      new BalanceService(),
      new AllocationService(prisma),
    );
    userId = (
      await prisma.user.create({
        data: {
          firstName: 'Labels',
          lastName: 'Test',
          email: `labels-${randomUUID()}@example.invalid`,
          password: 'unused',
        },
      })
    ).id;
    const book = async (name: string, type: 'OPERATING' | 'ESCROW') =>
      (await prisma.book.create({ data: { name, type, userId } })).id;
    expense = await book('Expense', 'OPERATING');
    savings = await book('Savings', 'ESCROW');
    const wallet = async (bookId: string, name: string) =>
      (await prisma.bookWallet.create({ data: { bookId, name, isMain: true } }))
        .id;
    cityId = await wallet(expense, 'City Bank');
    ucbId = await wallet(savings, 'UCB');
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  it('leaves every label empty on a row linked to nothing', async () => {
    const plain = await row({ type: 'EXPENSE', amount: '10' });
    expect(await listed(plain.id)).toMatchObject({
      category: null,
      paymentMethod: null,
      loan: null,
      loanRepayment: null,
      dps: null,
      premium: null,
      transfer: null,
      transferFeeFor: null,
      wallet: { id: cityId, name: 'City Bank' },
    });
  });

  it('names the category and the old payment method', async () => {
    const category = await prisma.category.create({
      data: { name: 'Food', userId },
    });
    const method = await prisma.paymentMethod.create({
      data: { name: 'Old card', userId },
    });
    const lunch = await row({
      type: 'EXPENSE',
      amount: '120.50',
      categoryId: category.id,
      paymentMethodId: method.id,
    });
    const item = await listed(lunch.id);
    expect(item.category).toEqual({ id: category.id, name: 'Food' });
    expect(item.paymentMethod).toEqual({ id: method.id, name: 'Old card' });
    expect(item.amount.toFixed(2)).toBe('120.50');
  });

  it('names loans, repayments and DPS accounts', async () => {
    const loan = await prisma.loan.create({
      data: {
        bookId: expense,
        direction: 'LENT',
        personName: 'Karim',
        principal: '500',
        date: new Date('2026-01-01'),
        expectedPayoffDate: new Date('2026-06-01'),
      },
    });
    const repaid = await row({
      type: 'INCOME',
      amount: '100',
      loanId: loan.id,
    });
    const repayment = await prisma.loanRepayment.create({
      data: {
        loanId: loan.id,
        amount: '100',
        date: new Date('2026-02-01'),
        transactionId: repaid.id,
      },
    });
    const dps = await prisma.dps.create({
      data: {
        bookId: expense,
        bankName: 'DBBL',
        installmentAmount: '200',
        tenureMonths: 12,
        startDate: new Date('2026-01-01'),
      },
    });
    const installment = await row({
      type: 'EXPENSE',
      amount: '200',
      dpsId: dps.id,
    });

    const loanRow = await listed(repaid.id);
    expect(loanRow.loan).toEqual({
      id: loan.id,
      personName: 'Karim',
      direction: 'LENT',
    });
    expect(loanRow.loanRepayment).toEqual({ id: repayment.id });
    expect((await listed(installment.id)).dps).toEqual({
      id: dps.id,
      bankName: 'DBBL',
    });
  });

  it('shows each leg of a transfer the other side, and names the fee row', async () => {
    const { transfer, out, into } = await transferToSavings('18.50');
    const fee = await row({ type: 'EXPENSE', amount: '18.50' });
    await prisma.transfer.update({
      where: { id: transfer.id },
      data: { feeTransactionId: fee.id },
    });

    expect((await listed(out.id)).transfer).toEqual({
      id: transfer.id,
      direction: 'OUT',
      otherBookId: savings,
      otherBookName: 'Savings',
      otherPaymentMethodName: 'UCB',
      fee: '18.50',
    });
    expect((await listed(into.id, savings)).transfer).toMatchObject({
      direction: 'IN',
      otherBookName: 'Expense',
      otherPaymentMethodName: 'City Bank',
    });
    expect((await listed(fee.id)).transferFeeFor).toEqual({ id: transfer.id });
  });

  it('lists a transfer inside the book once, as its outgoing row', async () => {
    const cash = await prisma.bookWallet.create({
      data: { bookId: expense, name: 'Cash', startsAt: new Date('2026-01-01') },
    });
    const transfer = await prisma.transfer.create({
      data: {
        userId,
        fromBookId: expense,
        toBookId: expense,
        fromWalletId: cityId,
        toWalletId: cash.id,
        amount: '50',
        date: new Date(),
      },
    });
    const leg = (type: TransactionType, walletId: string | null) =>
      row({ type, amount: '50', walletId, transferId: transfer.id });
    const out = await leg('TRANSFER_OUT', null);
    const into = await leg('TRANSFER_IN', cash.id);
    expect((await listed(out.id)).transfer?.otherPaymentMethodName).toBe(
      'Cash',
    );
    expect(await listed(into.id)).toBeUndefined();
  });

  it('keeps listing money from a deleted book, with its old names', async () => {
    const { transfer, into } = await transferToSavings();
    await prisma.transfer.update({
      where: { id: transfer.id },
      data: {
        fromBookId: null,
        fromWalletId: null,
        deletedFromBookName: 'Old book',
        deletedFromWalletName: 'Old wallet',
      },
    });
    expect((await listed(into.id, savings)).transfer).toMatchObject({
      otherBookId: null,
      otherBookName: 'Old book',
      otherPaymentMethodName: 'Old wallet',
    });
  });

  it('names the premium on the row that paid it, both legs of a transfer that did, and its payout', async () => {
    const life = await premium('Life policy');
    const bill = await row({ type: 'EXPENSE', amount: '1000' });
    await paidBy(life.id, bill.id);
    const payout = await row({
      type: 'INCOME',
      amount: '9000',
      premiumPayoutId: life.id,
    });
    const pension = await premium('Pension');
    const { out, into } = await transferToSavings();
    await paidBy(pension.id, out.id);

    const paid = (of: { id: string; name: string }) => ({
      id: of.id,
      name: of.name,
      role: 'PAYMENT',
    });
    expect((await listed(bill.id)).premium).toEqual(paid(life));
    expect((await listed(payout.id)).premium).toEqual({
      ...paid(life),
      role: 'PAYOUT',
    });
    expect((await listed(out.id)).premium).toEqual(paid(pension));
    expect((await listed(into.id, savings)).premium).toEqual(paid(pension));
  });
});
