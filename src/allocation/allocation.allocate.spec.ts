import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AllocationService } from './allocation.service';

const decimal = (value: string) => new Prisma.Decimal(value);
const date = new Date('2026-12-02T11:00:00.000Z');

// UCB tracker still owes ৳3,000 to its emergency fund; ৳2,000 arrives.
function setup() {
  const tx = {
    allocationBatch: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'batch' }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ unallocatedAmount: decimal('0') }),
      findUnique: jest.fn().mockResolvedValue({ id: 'batch' }),
    },
    emergencyFund: {
      groupBy: jest
        .fn()
        .mockResolvedValue([
          { type: 'WITHDRAWAL', _sum: { amount: decimal('3000') } },
        ]),
      create: jest.fn().mockResolvedValue({ id: 'repayment' }),
    },
    reserveAllocation: { create: jest.fn().mockResolvedValue({}) },
    // bKash is a non-main wallet of the book that started before the allocation.
    bookWallet: {
      findFirst: jest.fn().mockResolvedValue({ id: 'bkash-wallet' }),
    },
    transaction: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ paymentMethodId: 'bkash-pm', walletId: null }),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({ amount: decimal('0') }),
      delete: jest.fn().mockResolvedValue({}),
    },
    sinkingFund: { findMany: jest.fn().mockResolvedValue([]) },
    goal: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new AllocationService({} as PrismaService);
  return {
    tx,
    service,
    allocate: (transfer?: {
      walletId: string | null;
      paymentMethodId: string | null;
    }) =>
      service.allocate(
        tx as unknown as Prisma.TransactionClient,
        'ucb',
        decimal('2000'),
        date,
        'note',
        'source',
        transfer,
      ),
  };
}

describe('Allocating to emergency-fund debt', () => {
  it('turns that part of income into a repayment in the wallet the income arrived in', async () => {
    const { tx, allocate } = setup();
    tx.transaction.findUnique.mockResolvedValue({
      paymentMethodId: null,
      walletId: 'bkash-wallet',
    });
    await allocate();

    expect(tx.transaction.findUnique).toHaveBeenCalledWith({
      where: { id: 'source' },
      select: { paymentMethodId: true, walletId: true },
    });
    // The income names its wallet, so no payment-method lookup is needed.
    expect(tx.bookWallet.findFirst).not.toHaveBeenCalled();
    expect(tx.emergencyFund.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'REPAYMENT',
        amount: decimal('2000'),
        paymentMethodId: null,
        walletId: 'bkash-wallet',
      }) as unknown,
    });
    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'INCOME',
        emergencyFundId: 'repayment',
        walletId: 'bkash-wallet',
      }) as unknown,
    });
  });

  it('places income saved before rows named a wallet by its payment method', async () => {
    const { tx, allocate } = setup();
    await allocate();

    expect(tx.emergencyFund.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'REPAYMENT',
        amount: decimal('2000'),
        paymentMethodId: 'bkash-pm',
        walletId: 'bkash-wallet',
      }) as unknown,
    });
    expect(tx.bookWallet.findFirst).toHaveBeenCalledWith({
      where: {
        bookId: 'ucb',
        paymentMethodId: 'bkash-pm',
        isMain: false,
        startsAt: { lte: date },
      },
      select: { id: true },
    });
    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'INCOME',
        amount: decimal('2000'),
        emergencyFundId: 'repayment',
        paymentMethodId: 'bkash-pm',
        walletId: 'bkash-wallet',
      }) as unknown,
    });
    expect(tx.transaction.update).toHaveBeenCalledWith({
      where: { id: 'source' },
      data: { amount: { decrement: decimal('2000') } },
      select: { amount: true },
    });
    expect(tx.transaction.delete).toHaveBeenCalledWith({
      where: { id: 'source' },
    });
  });

  it('puts money allocated without a source row in the main wallet', async () => {
    const { tx, service } = setup();
    await service.allocate(
      tx as unknown as Prisma.TransactionClient,
      'ucb',
      decimal('2000'),
      date,
      'Manual allocation',
    );
    expect(tx.transaction.findUnique).not.toHaveBeenCalled();
    expect(tx.emergencyFund.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paymentMethodId: null,
        walletId: null,
      }) as unknown,
    });
  });

  it('keeps a transfer leg whole and writes only the repayment, on the target wallet', async () => {
    const { tx, allocate } = setup();
    await allocate({ walletId: 'ucb-wallet', paymentMethodId: null });

    expect(tx.emergencyFund.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'REPAYMENT',
        amount: decimal('2000'),
        paymentMethodId: null,
        walletId: 'ucb-wallet',
      }) as unknown,
    });
    expect(tx.reserveAllocation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'EMERGENCY_REPAYMENT',
        emergencyFundId: 'repayment',
      }) as unknown,
    });
    expect(tx.transaction.create).not.toHaveBeenCalled();
    expect(tx.transaction.update).not.toHaveBeenCalled();
    expect(tx.transaction.delete).not.toHaveBeenCalled();
  });
});

describe('Goal deposits made by an allocation', () => {
  it('record the allocation that made them', async () => {
    const { tx, allocate } = setup();
    tx.emergencyFund.groupBy.mockResolvedValue([]);
    tx.allocationBatch.findUniqueOrThrow.mockResolvedValue({
      unallocatedAmount: decimal('2000'),
    });
    tx.goal.findMany.mockResolvedValue([
      {
        id: 'bike',
        name: 'Bike',
        targetAmount: decimal('5000'),
        savedAmount: decimal('0'),
      },
    ]);
    tx.reserveAllocation.create.mockResolvedValue({ id: 'reserve' });
    const goalDeposit = { create: jest.fn().mockResolvedValue({}) };
    const goal = { ...tx.goal, update: jest.fn().mockResolvedValue({}) };
    Object.assign(tx, { goalDeposit, goal });

    await allocate({ walletId: 'ucb-wallet', paymentMethodId: null });

    expect(goalDeposit.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        goalId: 'bike',
        amount: decimal('2000'),
        reserveAllocationId: 'reserve',
      }) as unknown,
    });
  });
});
