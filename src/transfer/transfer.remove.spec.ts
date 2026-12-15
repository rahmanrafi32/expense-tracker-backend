import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { TransferService } from './transfer.service';

type Stored = {
  fromBookId: string | null;
  toBookId: string | null;
  feeTransactionId: string | null;
  legs: { id: string; type: string }[];
};

// Expense › City Bank → UCB tracker › UCB, with a ৳10 fee.
const crossBook: Stored = {
  fromBookId: 'expense',
  toBookId: 'ucb',
  feeTransactionId: 'fee',
  legs: [
    { id: 'out', type: 'TRANSFER_OUT' },
    { id: 'in', type: 'TRANSFER_IN' },
  ],
};

function setup(stored: Stored | null) {
  const calls: string[] = [];
  const log =
    (name: string, result: unknown = {}) =>
    (...args: unknown[]) => {
      calls.push(
        `${name}${args.length && typeof args[1] !== 'undefined' ? `:${JSON.stringify(args[1])}` : ''}`,
      );
      return Promise.resolve(result);
    };
  const lock = (name: string, rows: unknown[]) => () => {
    calls.push(name);
    return Promise.resolve(rows);
  };
  const tx = {
    $queryRaw: jest
      .fn()
      .mockImplementationOnce(
        lock('lock transfer', stored ? [{ id: 't' }] : []),
      )
      .mockImplementation(lock('lock books', [])),
    transfer: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(stored),
      delete: jest.fn().mockImplementation(log('delete transfer')),
    },
    transaction: {
      delete: jest.fn().mockImplementation(log('delete fee')),
    },
    premiumPayment: { count: jest.fn().mockResolvedValue(0) },
  };
  const prisma = {
    $transaction: jest.fn(
      (run: (client: Prisma.TransactionClient) => Promise<unknown>) =>
        run(tx as unknown as Prisma.TransactionClient),
    ),
  };
  const allocation = {
    undoAllocation: jest.fn().mockImplementation(log('undo allocation')),
    restoreConsumed: jest.fn().mockImplementation(log('restore consumed')),
  };
  const balance = {
    updateBookBalance: jest.fn().mockImplementation(log('balance')),
  };
  const service = new TransferService(
    prisma as unknown as PrismaService,
    balance as unknown as BalanceService,
    allocation as unknown as AllocationService,
  );
  return { tx, allocation, balance, service, calls };
}

describe('DELETE /transfers/:id', () => {
  it('undoes the allocation, gives back used money, deletes everything and recalculates both books', async () => {
    const { tx, service, calls } = setup(crossBook);
    await service.remove('user', 'transfer');

    expect(calls).toEqual([
      'lock transfer',
      'lock books',
      'undo allocation:"in"',
      'restore consumed:["out","fee"]',
      'delete fee',
      'delete transfer',
      'balance:"expense"',
      'balance:"ucb"',
    ]);
    expect(tx.transaction.delete).toHaveBeenCalledWith({
      where: { id: 'fee' },
    });
    expect(tx.transfer.delete).toHaveBeenCalledWith({
      where: { id: 'transfer' },
    });
  });

  it('recalculates a same-book transfer’s book once', async () => {
    const { balance, service } = setup({
      ...crossBook,
      toBookId: 'expense',
      feeTransactionId: null,
    });
    await service.remove('user', 'transfer');
    expect(balance.updateBookBalance).toHaveBeenCalledTimes(1);
  });

  it('removes only what is left after one side’s book was deleted', async () => {
    const { tx, allocation, balance, service } = setup({
      fromBookId: null,
      toBookId: 'ucb',
      feeTransactionId: null,
      legs: [{ id: 'in', type: 'TRANSFER_IN' }],
    });
    await service.remove('user', 'transfer');

    expect(allocation.undoAllocation).toHaveBeenCalledWith(
      expect.anything(),
      'in',
    );
    expect(allocation.restoreConsumed).toHaveBeenCalledWith(
      expect.anything(),
      [],
    );
    expect(tx.transaction.delete).not.toHaveBeenCalled();
    expect(balance.updateBookBalance).toHaveBeenCalledTimes(1);
    expect(balance.updateBookBalance).toHaveBeenCalledWith(
      expect.anything(),
      'ucb',
    );
  });

  it('is not found when already gone or owned by someone else', async () => {
    const { tx, allocation, service } = setup(null);
    await expect(service.remove('user', 'transfer')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(allocation.undoAllocation).not.toHaveBeenCalled();
    expect(tx.transfer.delete).not.toHaveBeenCalled();
  });
});
