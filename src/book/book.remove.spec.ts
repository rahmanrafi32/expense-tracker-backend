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
    $executeRaw: jest.fn(track('keepNames', 1)),
    transfer: {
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
  it('keeps the book and wallet names on its transfers, then deletes the book and orphaned transfers', async () => {
    const { service, tx, calls } = setup();

    await expect(service.remove('b1', 'u1')).resolves.toBe(book);

    expect(calls).toEqual([
      'lock',
      'keepNames',
      'keepNames',
      'delete',
      'deleteMany',
    ]);
    // The book's name goes on both sides' transfers (checked against PostgreSQL in
    // wallet-ids.integration.spec.ts).
    const [fromSide, toSide] = tx.$executeRaw.mock.calls as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ][];
    expect(fromSide.slice(1)).toEqual(['Expense', 'b1']);
    expect(toSide.slice(1)).toEqual(['Expense', 'b1']);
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
