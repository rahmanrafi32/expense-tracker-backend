import { UnauthorizedException } from '@nestjs/common';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { BookService } from './book.service';

const book = { id: 'b1', userId: 'u1', name: 'Expense' };

function setup() {
  const calls: string[] = [];
  const track =
    <T>(name: string, value?: T) =>
    (...args: unknown[]) => {
      calls.push(name);
      return Promise.resolve(value ?? args);
    };
  const tx = {
    $queryRaw: jest.fn(track('lock')),
    transfer: {
      updateMany: jest.fn(track('updateMany', { count: 1 })),
      deleteMany: jest.fn(track('deleteMany', { count: 1 })),
    },
    book: { delete: jest.fn(track('delete', book)) },
  };
  const prisma = {
    book: { findUnique: jest.fn().mockResolvedValue(book) },
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  };
  return {
    service: new BookService(
      prisma as unknown as PrismaService,
      {} as BalanceService,
    ),
    tx,
    calls,
  };
}

describe('BookService.remove', () => {
  it('keeps the book name on its transfers, then deletes the book and orphaned transfers', async () => {
    const { service, tx, calls } = setup();

    await expect(service.remove('b1', 'u1')).resolves.toBe(book);

    expect(calls).toEqual([
      'lock',
      'updateMany',
      'updateMany',
      'delete',
      'deleteMany',
    ]);
    expect(tx.transfer.updateMany).toHaveBeenCalledWith({
      where: { fromBookId: 'b1' },
      data: { deletedFromBookName: 'Expense' },
    });
    expect(tx.transfer.updateMany).toHaveBeenCalledWith({
      where: { toBookId: 'b1' },
      data: { deletedToBookName: 'Expense' },
    });
    expect(tx.book.delete).toHaveBeenCalledWith({ where: { id: 'b1' } });
    expect(tx.transfer.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1', fromBookId: null, toBookId: null },
    });
  });

  it("refuses another user's book without touching anything", async () => {
    const { service, calls } = setup();
    await expect(service.remove('b1', 'u2')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(calls).toEqual([]);
  });
});
