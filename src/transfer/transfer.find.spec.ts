import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { TransferService } from './transfer.service';

const stored = {
  id: 'transfer',
  fromBookId: 'expense',
  toBookId: 'ucb',
  fromPaymentMethodId: 'city',
  toPaymentMethodId: 'ucb-account',
  deletedFromBookName: null,
  deletedToBookName: null,
  amount: new Prisma.Decimal('2000'),
  fee: new Prisma.Decimal('10.5'),
  date: new Date('2026-12-02T11:00:00.000Z'),
  remark: 'Insurance',
  createdAt: new Date('2026-12-02T11:00:01.000Z'),
  fromBook: { name: 'Expense' },
  toBook: { name: 'UCB tracker' },
  fromPaymentMethod: { name: 'City Bank' },
  toPaymentMethod: { name: 'UCB' },
  legs: [],
};

function setup(found: unknown) {
  const findFirst = jest.fn().mockResolvedValue(found);
  const service = new TransferService(
    { transfer: { findFirst } } as unknown as PrismaService,
    {} as BalanceService,
    {} as AllocationService,
  );
  return { findFirst, service };
}

describe('GET /transfers/:id', () => {
  it('returns both sides with book and wallet names, and exact amounts', async () => {
    const { findFirst, service } = setup(stored);
    await expect(service.findOne('user', 'transfer')).resolves.toEqual({
      id: 'transfer',
      from: {
        bookId: 'expense',
        bookName: 'Expense',
        paymentMethodId: 'city',
        walletName: 'City Bank',
      },
      to: {
        bookId: 'ucb',
        bookName: 'UCB tracker',
        paymentMethodId: 'ucb-account',
        walletName: 'UCB',
      },
      amount: '2000.00',
      fee: '10.50',
      date: stored.date,
      remark: 'Insurance',
      createdAt: stored.createdAt,
      emergency: null,
      premium: null,
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'transfer', userId: 'user' } }),
    );
  });

  it('names the emergency entry the transfer recorded', async () => {
    const entry = {
      id: 'entry',
      type: 'WITHDRAWAL',
      amount: new Prisma.Decimal('10000'),
    };
    const { service } = setup({
      ...stored,
      legs: [
        { emergencyFund: entry, allocationBatch: null },
        { emergencyFund: null, allocationBatch: { allocations: [] } },
      ],
    });
    await expect(service.findOne('user', 'transfer')).resolves.toMatchObject({
      emergency: { id: 'entry', type: 'WITHDRAWAL', amount: '10000.00' },
    });
  });

  it('names the repayment its arrival made', async () => {
    const entry = {
      id: 'entry',
      type: 'REPAYMENT',
      amount: new Prisma.Decimal('4000'),
    };
    const { service } = setup({
      ...stored,
      legs: [
        { emergencyFund: null, allocationBatch: null },
        {
          emergencyFund: null,
          allocationBatch: { allocations: [{ emergencyFund: entry }] },
        },
      ],
    });
    await expect(service.findOne('user', 'transfer')).resolves.toMatchObject({
      emergency: { id: 'entry', type: 'REPAYMENT', amount: '4000.00' },
    });
  });

  it('keeps the name of a deleted book', async () => {
    const { service } = setup({
      ...stored,
      toBookId: null,
      toBook: null,
      deletedToBookName: 'UCB tracker',
    });
    const detail = await service.findOne('user', 'transfer');
    expect(detail.to).toMatchObject({ bookId: null, bookName: 'UCB tracker' });
  });

  it("is not found for another user's transfer", async () => {
    const { service } = setup(null);
    await expect(service.findOne('other', 'transfer')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
