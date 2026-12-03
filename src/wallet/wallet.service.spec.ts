import { NotFoundException } from '@nestjs/common';
import { Prisma, WalletKind } from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { WalletService } from './wallet.service';

const BKASH_START = new Date('2026-12-01T06:00:00.000Z');
const NAGAD_START = new Date('2026-12-01T07:00:00.000Z');

type Total = {
  type: string;
  _sum: { amount: Prisma.Decimal };
  _count: { _all: number };
};
const total = (type: string, amount: string, count = 1): Total => ({
  type,
  _sum: { amount: new Prisma.Decimal(amount) },
  _count: { _all: count },
});

function wallet(
  id: string,
  name: string,
  fields: Partial<{
    isMain: boolean;
    startsAt: Date | null;
    opening: string | null;
    archivedAt: Date | null;
    kind: WalletKind;
  }> = {},
) {
  const opening = fields.opening ?? null;
  return {
    id,
    paymentMethodId: `${id}-method`,
    kind: fields.kind ?? WalletKind.OTHER,
    isMain: fields.isMain ?? false,
    isDefault: fields.isMain ?? false,
    sortOrder: 0,
    startsAt: fields.startsAt ?? null,
    archivedAt: fields.archivedAt ?? null,
    openingTransactionId: opening ? `${id}-opening` : null,
    paymentMethod: { name },
    openingTransaction: opening
      ? { amount: new Prisma.Decimal(opening) }
      : null,
  };
}

/**
 * City Bank (main): +1000 salary, −300 rent, −500 sent to bKash.
 * bKash: +200 opening, +500 from City Bank, −50 spent.
 * Nagad (archived): +100 opening, −100 spent.
 */
function setup({
  wallets = [
    wallet('city', 'City Bank', { isMain: true, kind: WalletKind.BANK }),
    wallet('bkash', 'bKash', {
      startsAt: BKASH_START,
      opening: '200',
      kind: WalletKind.MFS,
    }),
    wallet('nagad', 'Nagad', {
      startsAt: NAGAD_START,
      opening: '100',
      archivedAt: new Date(),
    }),
  ],
  book = { id: 'book' },
}: {
  wallets?: ReturnType<typeof wallet>[];
  book?: { id: string } | null;
} = {}) {
  const totalsByMethod: Record<string, Total[]> = {
    'bkash-method': [
      total('OPENING_BALANCE', '200'),
      total('TRANSFER_IN', '500'),
      total('EXPENSE', '50'),
    ],
    'nagad-method': [total('OPENING_BALANCE', '100'), total('EXPENSE', '100')],
  };
  const bookTotals = [
    total('INCOME', '1000'),
    total('EXPENSE', '450', 3),
    total('OPENING_BALANCE', '300', 2),
    total('TRANSFER_OUT', '500'),
    total('TRANSFER_IN', '500'),
  ];
  const prisma = {
    book: { findFirst: jest.fn().mockResolvedValue(book) },
    bookWallet: { findMany: jest.fn().mockResolvedValue(wallets) },
    transaction: {
      groupBy: jest.fn(({ where }: { where: Prisma.TransactionWhereInput }) =>
        Promise.resolve(
          typeof where.paymentMethodId === 'string'
            ? (totalsByMethod[where.paymentMethodId] ?? [])
            : bookTotals,
        ),
      ),
    },
    $transaction: jest.fn((queries: Promise<unknown>[]) =>
      Promise.all(queries),
    ),
  };
  return {
    prisma,
    service: new WalletService(
      prisma as unknown as PrismaService,
      {} as BalanceService,
    ),
  };
}

describe('WalletService.findAll', () => {
  it('gives each wallet its balance, with the main wallet holding the rest', async () => {
    const { service } = setup();
    const result = await service.findAll('user', { bookId: 'book' });

    expect(result.total).toBe('850.00');
    expect(result.wallets).toEqual([
      expect.objectContaining({
        id: 'city',
        name: 'City Bank',
        kind: 'BANK',
        balance: '200.00',
        isMain: true,
        openingBalance: null,
        hasActivity: true,
      }),
      expect.objectContaining({
        id: 'bkash',
        name: 'bKash',
        kind: 'MFS',
        balance: '650.00',
        isMain: false,
        startsAt: BKASH_START,
        openingBalance: '200.00',
        archived: false,
        hasActivity: true,
      }),
    ]);
  });

  it('lists archived wallets only when asked, and always counts them', async () => {
    const { service } = setup();
    const result = await service.findAll('user', {
      bookId: 'book',
      includeArchived: true,
    });

    expect(result.wallets.map((view) => [view.id, view.balance])).toEqual([
      ['city', '200.00'],
      ['bkash', '650.00'],
      ['nagad', '0.00'],
    ]);
    expect(result.wallets[2]).toMatchObject({ archived: true });
  });

  it('adds up to the book balance', async () => {
    const { service } = setup();
    const result = await service.findAll('user', {
      bookId: 'book',
      includeArchived: true,
    });

    const sum = result.wallets.reduce(
      (acc, view) => acc.plus(view.balance),
      new Prisma.Decimal(0),
    );
    expect(sum.toFixed(2)).toBe(result.total);
  });

  it('counts only rows with the wallet’s method from the day it started', async () => {
    const { prisma, service } = setup();
    await service.findAll('user', { bookId: 'book' });

    const wheres = prisma.transaction.groupBy.mock.calls.map(
      ([args]) => args.where,
    );
    expect(wheres).toEqual([
      { bookId: 'book' },
      {
        bookId: 'book',
        paymentMethodId: 'bkash-method',
        date: { gte: BKASH_START },
      },
      {
        bookId: 'book',
        paymentMethodId: 'nagad-method',
        date: { gte: NAGAD_START },
      },
    ]);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Array), {
      isolationLevel: 'RepeatableRead',
    });
  });

  it('has no activity when only the opening balance was recorded', async () => {
    const { prisma, service } = setup({
      wallets: [
        wallet('city', 'City Bank', { isMain: true }),
        wallet('nagad', 'Nagad', { startsAt: NAGAD_START, opening: '100' }),
      ],
    });
    prisma.transaction.groupBy.mockImplementation(({ where }) =>
      Promise.resolve(
        where.paymentMethodId === 'nagad-method'
          ? [total('OPENING_BALANCE', '100')]
          : [total('INCOME', '1000'), total('OPENING_BALANCE', '100')],
      ),
    );
    const result = await service.findAll('user', { bookId: 'book' });

    expect(result.wallets[1]).toMatchObject({
      balance: '100.00',
      hasActivity: false,
    });
    expect(result.wallets[0]).toMatchObject({ balance: '1000.00' });
  });

  it('returns no wallets and the book balance when wallets are off', async () => {
    const { service } = setup({ wallets: [] });
    const result = await service.findAll('user', { bookId: 'book' });

    expect(result).toEqual({ wallets: [], total: '850.00' });
  });

  it('rejects a book the user does not own', async () => {
    const { prisma, service } = setup({ book: null });

    await expect(
      service.findAll('user', { bookId: 'book' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.bookWallet.findMany).not.toHaveBeenCalled();
  });
});
