import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { BalanceService } from '../balance/balance.service';
import { AllocationService } from '../allocation/allocation.service';
import { Prisma } from '@prisma/client';
import { TransactionService } from './transaction.service';

const BOOK_ID = '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a';

describe('Transaction export', () => {
  function setup(book: { id: string } | null = { id: BOOK_ID }) {
    const prisma = {
      book: { findFirst: jest.fn().mockResolvedValue(book) },
      transaction: {
        findMany: jest
          .fn<Promise<unknown[]>, [Prisma.TransactionFindManyArgs]>()
          .mockResolvedValue([]),
      },
    };
    return {
      prisma,
      service: new TransactionService(
        prisma as unknown as PrismaService,
        {} as BalanceService,
        {} as AllocationService,
      ),
    };
  }

  it('returns the whole book in one query when no range is given', async () => {
    const { prisma, service } = setup();
    await service.findAllForExport('user', { bookId: BOOK_ID });
    expect(prisma.book.findFirst).toHaveBeenCalledWith({
      where: { id: BOOK_ID, userId: 'user' },
      select: { id: true },
    });
    expect(prisma.transaction.findMany).toHaveBeenCalledTimes(1);
    const args = prisma.transaction.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ bookId: BOOK_ID });
    expect(args.take).toBeUndefined();
    expect(args.skip).toBeUndefined();
  });

  it('limits the query to the requested range', async () => {
    const { prisma, service } = setup();
    await service.findAllForExport('user', {
      bookId: BOOK_ID,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T23:59:59.999Z',
    });
    const args = prisma.transaction.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      bookId: BOOK_ID,
      date: {
        gte: new Date('2026-01-01T00:00:00.000Z'),
        lte: new Date('2026-01-31T23:59:59.999Z'),
      },
    });
  });

  it('rejects a range whose start is after its end', async () => {
    const { prisma, service } = setup();
    await expect(
      service.findAllForExport('user', {
        bookId: BOOK_ID,
        from: '2026-02-01T00:00:00.000Z',
        to: '2026-01-01T00:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.transaction.findMany).not.toHaveBeenCalled();
  });

  it("rejects a book the user doesn't own", async () => {
    const { prisma, service } = setup(null);
    await expect(
      service.findAllForExport('user', { bookId: BOOK_ID }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.transaction.findMany).not.toHaveBeenCalled();
  });
});
