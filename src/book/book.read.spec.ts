import { Prisma } from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { BookService } from './book.service';

const USER = '0b6c3d4e-5f60-4a1b-8c2d-3e4f5a6b7c8d';

function setup(
  books: { id: string }[],
  sums: { bookId: string; _sum: { unallocatedAmount: Prisma.Decimal } }[],
) {
  const prisma = {
    book: {
      findMany: jest.fn().mockResolvedValue(books),
      findFirst: jest.fn().mockResolvedValue(books[0] ?? null),
    },
    allocationBatch: { groupBy: jest.fn().mockResolvedValue(sums) },
  };
  const service = new BookService(
    prisma as unknown as PrismaService,
    {} as BalanceService,
  );
  return { prisma, service };
}

describe('BookService unallocated amount', () => {
  it("adds each book's unallocated money to the list", async () => {
    const { prisma, service } = setup(
      [{ id: 'savings' }, { id: 'expense' }],
      [
        {
          bookId: 'savings',
          _sum: { unallocatedAmount: new Prisma.Decimal('1250.50') },
        },
      ],
    );

    const books = await service.findAllByUser(USER);

    expect(prisma.allocationBatch.groupBy).toHaveBeenCalledWith({
      by: ['bookId'],
      where: {
        bookId: { in: ['savings', 'expense'] },
        unallocatedAmount: { gt: 0 },
      },
      _sum: { unallocatedAmount: true },
    });
    expect(books.map((book) => book.unallocatedAmount.toFixed(2))).toEqual([
      '1250.50',
      '0.00',
    ]);
  });

  it('adds the unallocated money to one book', async () => {
    const { service } = setup(
      [{ id: 'savings' }],
      [
        {
          bookId: 'savings',
          _sum: { unallocatedAmount: new Prisma.Decimal('300') },
        },
      ],
    );

    const book = await service.findOwned('savings', USER);

    expect(book.unallocatedAmount.toFixed(2)).toBe('300.00');
  });

  it('skips the query when the user has no books', async () => {
    const { prisma, service } = setup([], []);

    await expect(service.findAllByUser(USER)).resolves.toEqual([]);
    expect(prisma.allocationBatch.groupBy).not.toHaveBeenCalled();
  });
});
