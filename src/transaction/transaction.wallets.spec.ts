import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../database/prisma.service';
import { BalanceService } from '../balance/balance.service';
import { AllocationService } from '../allocation/allocation.service';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import { TransactionService } from './transaction.service';

type Row = {
  type: string;
  transferId?: string | null;
  transferFeeFor?: { id: string } | null;
};

function setup(row: Row) {
  const stored = {
    id: 'transaction',
    bookId: 'book',
    loanId: null,
    dpsId: null,
    transferId: null,
    transferFeeFor: null,
    ...row,
  };
  const tx = {
    transaction: {
      update: jest.fn().mockResolvedValue(stored),
      delete: jest.fn().mockResolvedValue(stored),
    },
  };
  const prisma = {
    transaction: { findFirst: jest.fn().mockResolvedValue(stored) },
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
    $queryRaw: jest
      .fn()
      .mockResolvedValue([
        { id: 'transaction', balanceAfterTransaction: '100' },
      ]),
  };
  const balance = { updateBookBalance: jest.fn().mockResolvedValue(undefined) };
  return {
    prisma,
    service: new TransactionService(
      prisma as unknown as PrismaService,
      balance as unknown as BalanceService,
      {} as AllocationService,
    ),
  };
}

describe('Transfer and opening-balance rows on the transaction endpoints', () => {
  it.each<[string, Row, string]>([
    [
      'a transfer leg',
      { type: 'TRANSFER_OUT', transferId: 'transfer' },
      'Use transfer endpoints to change transfers',
    ],
    [
      'a transfer fee',
      { type: 'EXPENSE', transferFeeFor: { id: 'transfer' } },
      'Use transfer endpoints to change transfer fees',
    ],
    [
      'a wallet opening balance',
      { type: 'OPENING_BALANCE' },
      "Use wallet endpoints to change a wallet's opening balance",
    ],
  ])('rejects editing or deleting %s', async (_, row, message) => {
    const { prisma, service } = setup(row);

    await expect(
      service.update('user', 'transaction', { remark: 'changed' }),
    ).rejects.toEqual(new BadRequestException(message));
    await expect(service.remove('user', 'transaction')).rejects.toEqual(
      new BadRequestException(message),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('still edits and deletes ordinary rows', async () => {
    const { prisma, service } = setup({ type: 'EXPENSE' });

    await service.update('user', 'transaction', { remark: 'changed' });
    await service.remove('user', 'transaction');

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('signs transfers and opening balances correctly in the running balance', async () => {
    const { prisma, service } = setup({ type: 'EXPENSE' });

    await service.findOne('user', 'transaction');

    const [[query]] = prisma.$queryRaw.mock.calls as [[Prisma.Sql]];
    expect(query.sql).toContain('"type"::text IN (');
    expect(query.values).toEqual(
      expect.arrayContaining(['INCOME', 'TRANSFER_IN', 'OPENING_BALANCE']),
    );
    expect(query.values).not.toContain('TRANSFER_OUT');
    expect(query.values).not.toContain('EXPENSE');
  });

  it.each(['TRANSFER_IN', 'TRANSFER_OUT', 'OPENING_BALANCE'])(
    'does not accept %s as a type to create or update',
    async (type) => {
      const create = plainToInstance(CreateTransactionDto, {
        bookId: '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a',
        type,
        date: '2026-12-02',
        amount: '10.00',
        categoryId: '99348009-2d8d-4617-b56a-2871ec12b13d',
        paymentMethodId: '99348009-2d8d-4617-b56a-2871ec12b13d',
      });
      const update = plainToInstance(UpdateTransactionDto, { type });

      const createErrors = await validate(create);
      const updateErrors = await validate(update);

      expect(createErrors.map((error) => error.property)).toEqual(['type']);
      expect(updateErrors.map((error) => error.property)).toEqual(['type']);
    },
  );
});
