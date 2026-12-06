import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { BalanceService } from '../balance/balance.service';
import { AllocationService } from '../allocation/allocation.service';
import { TransactionService } from './transaction.service';

const BOOK_ID = '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a';
const ROWS = [
  { id: 'transaction', amount: new Prisma.Decimal('10.00'), walletId: null },
];
const WALLETS = [
  { id: 'main-wallet', isMain: true, name: 'City Bank' },
  { id: 'bkash', isMain: false, name: 'bKash' },
];
/** ROWS as exported: a row without a wallet id is in the main wallet. */
const EXPORTED = [
  { ...ROWS[0], wallet: { id: 'main-wallet', name: 'City Bank' } },
];

type EarlierTotal = {
  type: TransactionType;
  _sum: { amount: Prisma.Decimal | null };
};

describe('Transaction export', () => {
  function setup({
    book = { id: BOOK_ID },
    earlierTotals = [],
    rows = ROWS,
  }: {
    book?: { id: string } | null;
    earlierTotals?: EarlierTotal[];
    rows?: unknown[];
  } = {}) {
    const prisma = {
      book: { findFirst: jest.fn().mockResolvedValue(book) },
      bookWallet: { findMany: jest.fn().mockResolvedValue(WALLETS) },
      transaction: {
        findMany: jest
          .fn<Promise<unknown[]>, [Prisma.TransactionFindManyArgs]>()
          .mockResolvedValue(rows),
        groupBy: jest
          .fn<Promise<EarlierTotal[]>, [Prisma.TransactionGroupByArgs]>()
          .mockResolvedValue(earlierTotals),
      },
      // Array form: resolve each queued query in order.
      $transaction: jest.fn((queries: Promise<unknown>[]) =>
        Promise.all(queries),
      ),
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

  it('returns the whole book from a zero opening balance when no range is given', async () => {
    const { prisma, service } = setup();
    const result = await service.findAllForExport('user', { bookId: BOOK_ID });

    expect(result).toEqual({ transactions: EXPORTED, openingBalance: '0.00' });
    expect(prisma.book.findFirst).toHaveBeenCalledWith({
      where: { id: BOOK_ID, userId: 'user' },
      select: { id: true },
    });
    expect(prisma.transaction.findMany).toHaveBeenCalledTimes(1);
    const args = prisma.transaction.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ bookId: BOOK_ID });
    expect(args.take).toBeUndefined();
    expect(args.skip).toBeUndefined();
    expect(args.select).toMatchObject({ loanId: true, walletId: true });
    expect(prisma.bookWallet.findMany).toHaveBeenCalledWith({
      where: { bookId: BOOK_ID },
      select: { id: true, isMain: true, name: true },
    });
    expect(prisma.transaction.groupBy).not.toHaveBeenCalled();
  });

  it("names each row's wallet, and the main wallet for rows without one", async () => {
    const { service } = setup({
      rows: [
        { id: 'in-bkash', walletId: 'bkash' },
        { id: 'in-main', walletId: 'main-wallet' },
        { id: 'from-before-wallets', walletId: null },
      ],
    });
    const result = await service.findAllForExport('user', { bookId: BOOK_ID });

    expect(result.transactions).toEqual([
      {
        id: 'in-bkash',
        walletId: 'bkash',
        wallet: { id: 'bkash', name: 'bKash' },
      },
      {
        id: 'in-main',
        walletId: 'main-wallet',
        wallet: { id: 'main-wallet', name: 'City Bank' },
      },
      {
        id: 'from-before-wallets',
        walletId: null,
        wallet: { id: 'main-wallet', name: 'City Bank' },
      },
    ]);
  });

  it('leaves the wallet empty in a book that has none yet', async () => {
    const { prisma, service } = setup();
    prisma.bookWallet.findMany.mockResolvedValue([]);
    const result = await service.findAllForExport('user', { bookId: BOOK_ID });

    expect(result.transactions).toEqual([{ ...ROWS[0], wallet: null }]);
  });

  it('limits the rows to the range and sums everything before it, loans included', async () => {
    const { prisma, service } = setup({
      earlierTotals: [
        { type: 'EXPENSE', _sum: { amount: new Prisma.Decimal('250.75') } },
        { type: 'INCOME', _sum: { amount: new Prisma.Decimal('1000.50') } },
      ],
    });
    const result = await service.findAllForExport('user', {
      bookId: BOOK_ID,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T23:59:59.999Z',
    });

    expect(result).toEqual({
      transactions: EXPORTED,
      openingBalance: '749.75',
    });
    expect(prisma.transaction.findMany.mock.calls[0][0].where).toEqual({
      bookId: BOOK_ID,
      date: {
        gte: new Date('2026-01-01T00:00:00.000Z'),
        lte: new Date('2026-01-31T23:59:59.999Z'),
      },
    });
    // No `loanId` filter: loan cash is part of the book balance.
    expect(prisma.transaction.groupBy.mock.calls[0][0].where).toEqual({
      bookId: BOOK_ID,
      date: { lt: new Date('2026-01-01T00:00:00.000Z') },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('starts from zero when nothing happened before the range', async () => {
    const { service } = setup();
    const result = await service.findAllForExport('user', {
      bookId: BOOK_ID,
      from: '2026-01-01T00:00:00.000Z',
    });
    expect(result.openingBalance).toBe('0.00');
  });

  it('can open with a negative balance', async () => {
    const { service } = setup({
      earlierTotals: [
        { type: 'EXPENSE', _sum: { amount: new Prisma.Decimal('40') } },
      ],
    });
    const result = await service.findAllForExport('user', {
      bookId: BOOK_ID,
      from: '2026-01-01T00:00:00.000Z',
    });
    expect(result.openingBalance).toBe('-40.00');
  });

  it('counts transfers and wallet opening balances in the opening balance', async () => {
    const { service } = setup({
      earlierTotals: [
        { type: 'INCOME', _sum: { amount: new Prisma.Decimal('1000') } },
        { type: 'EXPENSE', _sum: { amount: new Prisma.Decimal('100') } },
        {
          type: 'OPENING_BALANCE',
          _sum: { amount: new Prisma.Decimal('200') },
        },
        { type: 'TRANSFER_OUT', _sum: { amount: new Prisma.Decimal('450') } },
        { type: 'TRANSFER_IN', _sum: { amount: new Prisma.Decimal('300.25') } },
      ],
    });
    const result = await service.findAllForExport('user', {
      bookId: BOOK_ID,
      from: '2026-01-01T00:00:00.000Z',
    });
    // 1000 − 100 + 200 − 450 + 300.25
    expect(result.openingBalance).toBe('950.25');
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
    const { prisma, service } = setup({ book: null });
    await expect(
      service.findAllForExport('user', { bookId: BOOK_ID }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.transaction.findMany).not.toHaveBeenCalled();
  });
});
