import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AllocationService } from './allocation.service';

const decimal = (value: string) => new Prisma.Decimal(value);

const cycleStart = new Date('2026-11-01T00:00:00.000Z');
const depositedAt = new Date('2026-12-02T11:00:00.000Z');

function setup(
  batch: unknown,
  linkedIncomeRows = 0,
  fund: unknown = { savedAmount: decimal('1500'), cycleStartedAt: cycleStart },
) {
  const tx = {
    allocationBatch: {
      findUnique: jest.fn().mockResolvedValue(batch),
      delete: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    allocationConsumption: { findMany: jest.fn() },
    goalDeposit: { delete: jest.fn().mockResolvedValue({}) },
    goal: { update: jest.fn().mockResolvedValue({}) },
    sinkingFundDeposit: { delete: jest.fn().mockResolvedValue({}) },
    sinkingFund: {
      findUnique: jest.fn().mockResolvedValue(fund),
      update: jest.fn().mockResolvedValue({}),
    },
    emergencyFund: { delete: jest.fn().mockResolvedValue({}) },
    transaction: { count: jest.fn().mockResolvedValue(linkedIncomeRows) },
  };
  return {
    tx,
    service: new AllocationService({} as PrismaService),
    client: tx as unknown as Prisma.TransactionClient,
  };
}

// ৳2,000 arrived in UCB: ৳500 repaid emergency debt, ৳1,000 went to Car insurance and ৳500 to
// the Bike goal.
const batch = {
  id: 'batch',
  allocations: [
    {
      emergencyFundId: 'repayment',
      goalDeposit: null,
      sinkingFundDeposit: null,
    },
    {
      emergencyFundId: null,
      goalDeposit: null,
      sinkingFundDeposit: {
        id: 'car-deposit',
        sinkingFundId: 'car',
        amount: decimal('1000'),
        createdAt: depositedAt,
      },
    },
    {
      emergencyFundId: null,
      goalDeposit: {
        id: 'bike-deposit',
        goalId: 'bike',
        amount: decimal('500'),
      },
      sinkingFundDeposit: null,
    },
  ],
};

describe('undoAllocation', () => {
  it('takes back exactly what the allocation put in, then removes it', async () => {
    const { tx, service, client } = setup(batch);
    await service.undoAllocation(client, 'transfer-in');

    expect(tx.allocationBatch.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sourceTransactionId: 'transfer-in' },
      }),
    );
    expect(tx.emergencyFund.delete).toHaveBeenCalledWith({
      where: { id: 'repayment' },
    });
    expect(tx.sinkingFundDeposit.delete).toHaveBeenCalledWith({
      where: { id: 'car-deposit' },
    });
    expect(tx.sinkingFund.update).toHaveBeenCalledWith({
      where: { id: 'car' },
      data: { savedAmount: { decrement: decimal('1000') } },
    });
    expect(tx.goalDeposit.delete).toHaveBeenCalledWith({
      where: { id: 'bike-deposit' },
    });
    expect(tx.goal.update).toHaveBeenCalledWith({
      where: { id: 'bike' },
      data: { savedAmount: { decrement: decimal('500') } },
    });
    expect(tx.allocationBatch.delete).toHaveBeenCalledWith({
      where: { id: 'batch' },
    });
  });

  it('keeps a sinking-fund deposit from a bill cycle that was already paid', async () => {
    // The bill was marked paid after the transfer: the fund reset to ৳0 for a new cycle.
    const { tx, service, client } = setup(batch, 0, {
      savedAmount: decimal('0'),
      cycleStartedAt: new Date('2026-12-05T00:00:00.000Z'),
    });
    await service.undoAllocation(client, 'transfer-in');
    expect(tx.sinkingFundDeposit.delete).not.toHaveBeenCalled();
    expect(tx.sinkingFund.update).not.toHaveBeenCalled();
  });

  it('never takes more out of a sinking fund than it holds', async () => {
    const { tx, service, client } = setup(batch, 0, {
      savedAmount: decimal('300'),
      cycleStartedAt: null,
    });
    await service.undoAllocation(client, 'transfer-in');
    expect(tx.sinkingFund.update).toHaveBeenCalledWith({
      where: { id: 'car' },
      data: { savedAmount: { decrement: decimal('300') } },
    });
  });

  it('skips deposits the user already removed by hand', async () => {
    const { tx, service, client } = setup({
      id: 'batch',
      allocations: [
        { emergencyFundId: null, goalDeposit: null, sinkingFundDeposit: null },
      ],
    });
    await service.undoAllocation(client, 'transfer-in');
    expect(tx.goal.update).not.toHaveBeenCalled();
    expect(tx.sinkingFund.update).not.toHaveBeenCalled();
    expect(tx.allocationBatch.delete).toHaveBeenCalled();
  });

  it('leaves a repayment that belongs to an income row', async () => {
    const { tx, service, client } = setup(batch, 1);
    await service.undoAllocation(client, 'income');
    expect(tx.emergencyFund.delete).not.toHaveBeenCalled();
  });

  it('does nothing when the money was never allocated', async () => {
    const { tx, service, client } = setup(null);
    await service.undoAllocation(client, 'transfer-in');
    expect(tx.allocationBatch.delete).not.toHaveBeenCalled();
  });
});

describe('restoreConsumed', () => {
  it('gives back the unallocated money each transaction used', async () => {
    const { tx, service, client } = setup(null);
    tx.allocationConsumption.findMany.mockResolvedValue([
      { batchId: 'old', amount: decimal('300') },
      { batchId: 'new', amount: decimal('10') },
    ]);
    await service.restoreConsumed(client, ['transfer-out', 'fee']);

    expect(tx.allocationConsumption.findMany).toHaveBeenCalledWith({
      where: { transactionId: { in: ['transfer-out', 'fee'] } },
      select: { batchId: true, amount: true },
    });
    expect(tx.allocationBatch.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'old' },
      data: { unallocatedAmount: { increment: decimal('300') } },
    });
    expect(tx.allocationBatch.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'new' },
      data: { unallocatedAmount: { increment: decimal('10') } },
    });
  });

  it('reads nothing for no transactions', async () => {
    const { tx, service, client } = setup(null);
    await service.restoreConsumed(client, []);
    expect(tx.allocationConsumption.findMany).not.toHaveBeenCalled();
  });
});
