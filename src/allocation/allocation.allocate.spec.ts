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
    transaction: {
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
    allocate: (transfer?: { paymentMethodId: string }) =>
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
  it('turns that part of income into a repayment, as before', async () => {
    const { tx, allocate } = setup();
    await allocate();

    expect(tx.emergencyFund.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'REPAYMENT',
        amount: decimal('2000'),
        paymentMethodId: 'a70e896c-f9a2-43b8-91c8-2fc537a264f2',
      }) as unknown,
    });
    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'INCOME',
        amount: decimal('2000'),
        emergencyFundId: 'repayment',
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

  it('keeps a transfer leg whole and writes only the repayment, on the target wallet', async () => {
    const { tx, allocate } = setup();
    await allocate({ paymentMethodId: 'ucb-wallet' });

    expect(tx.emergencyFund.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'REPAYMENT',
        amount: decimal('2000'),
        paymentMethodId: 'ucb-wallet',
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

    await allocate({ paymentMethodId: 'ucb-wallet' });

    expect(goalDeposit.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        goalId: 'bike',
        amount: decimal('2000'),
        reserveAllocationId: 'reserve',
      }) as unknown,
    });
  });
});
