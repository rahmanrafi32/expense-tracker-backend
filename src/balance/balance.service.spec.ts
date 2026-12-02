import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { BalanceService } from './balance.service';

describe('Book cash balance', () => {
  it('sums all cash movements exactly, including values that lose precision as JavaScript numbers', async () => {
    const tx = {
      transaction: {
        findMany: jest.fn().mockResolvedValue([
          { type: 'INCOME', amount: new Prisma.Decimal('999999999999.99') },
          { type: 'INCOME', amount: new Prisma.Decimal('0.01') },
          { type: 'EXPENSE', amount: new Prisma.Decimal('999999999999.99') },
        ]),
      },
      book: { update: jest.fn().mockResolvedValue({}) },
    };
    const service = new BalanceService({} as PrismaService);
    const result = await service.getBookBalanceWithTx(
      tx as unknown as Prisma.TransactionClient,
      'book',
    );
    expect(result.balance.toFixed(2)).toBe('0.01');
    expect(result.totalCashIn.toFixed(2)).toBe('1000000000000.00');
  });

  it('counts transfers and opening balances as cash movements', async () => {
    const tx = {
      transaction: {
        findMany: jest.fn().mockResolvedValue([
          { type: 'INCOME', amount: new Prisma.Decimal('500.00') },
          { type: 'OPENING_BALANCE', amount: new Prisma.Decimal('200.00') },
          { type: 'TRANSFER_OUT', amount: new Prisma.Decimal('300.00') },
          { type: 'TRANSFER_IN', amount: new Prisma.Decimal('300.00') },
          { type: 'TRANSFER_OUT', amount: new Prisma.Decimal('150.00') },
          { type: 'EXPENSE', amount: new Prisma.Decimal('10.00') },
        ]),
      },
    };
    const service = new BalanceService({} as PrismaService);
    const result = await service.getBookBalanceWithTx(
      tx as unknown as Prisma.TransactionClient,
      'book',
    );

    // 500 + 200 + (300 − 300 same-book transfer) − 150 sent to another book − 10 fee
    expect(result.balance.toFixed(2)).toBe('540.00');
    expect(result.totalCashIn.toFixed(2)).toBe('1000.00');
    expect(result.totalCashOut.toFixed(2)).toBe('460.00');
  });

  it('locks the book before recalculating and stores the new balance', async () => {
    const calls: string[] = [];
    const tx = {
      $queryRaw: jest.fn().mockImplementation(() => {
        calls.push('lock');
        return Promise.resolve([]);
      }),
      transaction: {
        findMany: jest.fn().mockImplementation(() => {
          calls.push('read');
          return Promise.resolve([
            { type: 'OPENING_BALANCE', amount: new Prisma.Decimal('200.00') },
            { type: 'TRANSFER_IN', amount: new Prisma.Decimal('50.00') },
          ]);
        }),
      },
      book: {
        update: jest.fn().mockImplementation(() => {
          calls.push('write');
          return Promise.resolve({});
        }),
      },
    };
    const service = new BalanceService({} as PrismaService);
    await service.updateBookBalance(
      tx as unknown as Prisma.TransactionClient,
      'book',
    );

    expect(calls).toEqual(['lock', 'read', 'write']);
    const [{ data }] = tx.book.update.mock.calls[0] as [
      { data: { bookTotalAmount: Prisma.Decimal } },
    ];
    expect(data.bookTotalAmount.toFixed(2)).toBe('250.00');
  });
});
