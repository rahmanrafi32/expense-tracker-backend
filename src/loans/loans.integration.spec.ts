import { hash } from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  createTestDatabase,
  describeWithDatabase,
  TestDatabase,
  testDatabaseUrl,
} from '../database/test-database.test-helper';
import { BalanceService } from '../balance/balance.service';
import { AllocationService } from '../allocation/allocation.service';
import { LoansService } from './loans.service';

// Explicit opt-in only. Each run creates and drops its own isolated schema.
describeWithDatabase('Loan PostgreSQL accounting and concurrency', () => {
  let database: TestDatabase | undefined;
  let prisma: PrismaService;
  let service: LoansService;
  let userId: string;
  let bookId: string;
  let paymentMethodId: string;
  const date = '2020-01-01';

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl!, 'loan_test');
    prisma = database.prisma;
    service = new LoansService(
      prisma,
      new BalanceService(prisma),
      new AllocationService(prisma),
    );
    const user = await prisma.user.create({
      data: {
        firstName: 'Loan',
        lastName: 'Test',
        email: `loan-${randomUUID()}@example.invalid`,
        password: await hash('unused-test-fixture', 4),
      },
    });
    userId = user.id;
    const method = await prisma.paymentMethod.create({
      data: { name: 'Cash', userId },
    });
    paymentMethodId = method.id;
  }, 30000);

  beforeEach(async () => {
    const book = await prisma.book.create({
      data: { name: 'Loan test', userId },
    });
    bookId = book.id;
  });

  afterAll(() => database?.drop());

  async function create(direction: 'LENT' | 'BORROWED' = 'BORROWED') {
    return service.create(userId, {
      bookId,
      direction,
      personName: 'Alex',
      amount: '100.00',
      date,
      expectedPayoffDate: '2020-02-01',
      paymentMethodId,
    });
  }

  it('serializes concurrent repayments so their sum cannot exceed principal', async () => {
    const loan = await create();
    const results = await Promise.allSettled([
      service.repay(userId, loan.id, { amount: '60', date, paymentMethodId }),
      service.repay(userId, loan.id, { amount: '60', date, paymentMethodId }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      (await service.findOne(userId, loan.id)).outstandingAmount.toFixed(2),
    ).toBe('40.00');
    expect(
      (
        await prisma.book.findUniqueOrThrow({ where: { id: bookId } })
      ).bookTotalAmount.toFixed(2),
    ).toBe('40.00');
    expect(await prisma.transaction.count({ where: { bookId } })).toBe(2);
    const settled = await service.repay(userId, loan.id, {
      amount: '40',
      date,
      paymentMethodId,
    });
    expect(settled.status).toBe('SETTLED');
    expect(settled.outstandingAmount.isZero()).toBe(true);
  });

  it('rolls back loan creation when posting its cash movement fails', async () => {
    await expect(
      service.create(userId, {
        bookId,
        direction: 'LENT',
        personName: 'Alex',
        amount: '100',
        date,
        expectedPayoffDate: '2020-02-01',
        paymentMethodId: randomUUID(),
      }),
    ).rejects.toThrow('Payment method not found');
    expect(await prisma.loan.count({ where: { bookId } })).toBe(0);
    expect(await prisma.transaction.count({ where: { bookId } })).toBe(0);
    expect(
      (
        await prisma.book.findUniqueOrThrow({ where: { id: bookId } })
      ).bookTotalAmount.isZero(),
    ).toBe(true);
  });

  it('restores consumed cash after deletion and cascades an entire book', async () => {
    const batch = await prisma.allocationBatch.create({
      data: {
        bookId,
        amount: new Prisma.Decimal(100),
        unallocatedAmount: new Prisma.Decimal(100),
        date: new Date(date),
      },
    });
    const loan = await create('LENT');
    expect(
      (
        await prisma.allocationBatch.findUniqueOrThrow({
          where: { id: batch.id },
        })
      ).unallocatedAmount.isZero(),
    ).toBe(true);
    await service.remove(userId, loan.id);
    expect(
      (
        await prisma.allocationBatch.findUniqueOrThrow({
          where: { id: batch.id },
        })
      ).unallocatedAmount.toFixed(2),
    ).toBe('100.00');
    const borrowed = await create();
    await service.repay(userId, borrowed.id, {
      amount: '20',
      date,
      paymentMethodId,
    });
    await prisma.book.delete({ where: { id: bookId } });
    expect(await prisma.loan.count({ where: { bookId } })).toBe(0);
    expect(await prisma.transaction.count({ where: { bookId } })).toBe(0);
    expect(
      await prisma.loanRepayment.count({ where: { loanId: borrowed.id } }),
    ).toBe(0);
  });
});
