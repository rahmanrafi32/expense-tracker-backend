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
    amount: new Prisma.Decimal('10.00'),
    date: new Date('2026-12-02T11:00:00.000Z'),
    paymentMethodId: '33333333-3333-4333-8333-333333333333',
    ...row,
  };
  const tx = {
    bookWallet: { findFirst: jest.fn().mockResolvedValue(null) },
    paymentMethod: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: '33333333-3333-4333-8333-333333333333' }),
    },
    transaction: {
      update: jest.fn().mockResolvedValue(stored),
      delete: jest.fn().mockResolvedValue(stored),
    },
  };
  const prisma = {
    transaction: { findFirst: jest.fn().mockResolvedValue(stored) },
    category: { findFirst: jest.fn().mockResolvedValue({ id: 'bank' }) },
    paymentMethod: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: '33333333-3333-4333-8333-333333333333' }),
    },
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

  describe('a transfer fee', () => {
    const fee: Row = { type: 'EXPENSE', transferFeeFor: { id: 'transfer' } };
    const locked =
      "Only a transfer fee's category and remark can be changed. Delete the transfer and record it again to change the rest";

    it('accepts the whole form when only the category and remark changed', async () => {
      const { prisma, service } = setup(fee);
      await service.update('user', 'transaction', {
        type: 'EXPENSE',
        amount: '10',
        date: '2026-12-02T11:00:00.000Z',
        paymentMethodId: '33333333-3333-4333-8333-333333333333',
        categoryId: '77777777-7777-4777-8777-777777777777',
        remark: 'NPSB charge',
        autoAllocate: false,
      } as UpdateTransactionDto);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('changes its category and remark', async () => {
      const { prisma, service } = setup(fee);
      await service.update('user', 'transaction', {
        categoryId: '77777777-7777-4777-8777-777777777777',
        remark: 'NPSB charge',
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it.each<[string, UpdateTransactionDto]>([
      ['amount', { amount: '20.00' }],
      ['date', { date: '2026-12-01T10:00:00.000Z' }],
      ['wallet', { paymentMethodId: '88888888-8888-4888-8888-888888888888' }],
      ['type', { type: 'INCOME' } as UpdateTransactionDto],
      ['amount with a remark', { remark: 'Fee', amount: '20.00' }],
    ])('keeps its %s locked', async (_, changes) => {
      const { prisma, service } = setup(fee);
      await expect(
        service.update('user', 'transaction', changes),
      ).rejects.toEqual(new BadRequestException(locked));
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('is deleted only with its transfer', async () => {
      const { prisma, service } = setup(fee);
      await expect(service.remove('user', 'transaction')).rejects.toEqual(
        new BadRequestException('Delete the transfer to remove its fee'),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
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

  it('counts a same-book transfer as no change in the running balance', async () => {
    const { prisma, service } = setup({ type: 'EXPENSE' });

    await service.findOne('user', 'transaction');

    // Book at ৳5,000; ৳2,000 City Bank → bKash. The visible outgoing row must still show ৳5,000.
    const [[query]] = prisma.$queryRaw.mock.calls as [[Prisma.Sql]];
    expect(query.sql).toContain(
      'LEFT JOIN "Transfer" tr ON tr."id" = t."transferId"',
    );
    expect(query.sql).toContain('WHEN tr."fromBookId" = tr."toBookId" THEN 0');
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

describe('Rows dated before their wallet started', () => {
  const bkash = {
    id: 'bkash-wallet',
    startsAt: new Date('2026-12-02T08:30:00.000Z'),
    name: 'bKash',
  };
  const stored = {
    id: 'transaction',
    bookId: 'book',
    type: 'EXPENSE',
    loanId: null,
    dpsId: null,
    transferId: null,
    transferFeeFor: null,
    paymentMethodId: 'city',
    date: new Date('2026-11-05T06:00:00.000Z'),
  };

  function setupWrites(wallet: typeof bkash | null) {
    const tx = {
      bookWallet: { findFirst: jest.fn().mockResolvedValue(wallet) },
      paymentMethod: {
        findFirst: jest.fn().mockResolvedValue({ id: 'bkash' }),
      },
      transaction: {
        create: jest.fn().mockResolvedValue(stored),
        update: jest.fn().mockResolvedValue(stored),
      },
    };
    const prisma = {
      book: { findFirst: jest.fn().mockResolvedValue({ type: 'EXPENSE' }) },
      category: { findFirst: jest.fn().mockResolvedValue({ id: 'food' }) },
      paymentMethod: {
        findFirst: jest.fn().mockResolvedValue({ id: 'bkash' }),
      },
      transaction: {
        findFirst: jest.fn().mockResolvedValue(stored),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) =>
        run(tx),
      ),
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { id: 'transaction', balanceAfterTransaction: '100' },
        ]),
    };
    const service = new TransactionService(
      prisma as unknown as PrismaService,
      { updateBookBalance: jest.fn() } as unknown as BalanceService,
      { consumeUnallocated: jest.fn() } as unknown as AllocationService,
    );
    return { tx, service };
  }

  it('rejects a new row in a wallet dated before the wallet was added', async () => {
    const { tx, service } = setupWrites(bkash);
    await expect(
      service.create('user', {
        bookId: 'book',
        type: 'EXPENSE',
        amount: '50.00',
        date: '2026-12-02T04:00:00.000Z',
        categoryId: 'food',
        paymentMethodId: 'bkash',
      } as CreateTransactionDto),
    ).rejects.toThrow("bKash wasn't a wallet");
    expect(tx.bookWallet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          paymentMethodId: 'bkash',
          isMain: false,
        }) as unknown,
      }),
    );
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('saves a row recorded seconds before the wallet started at the wallet’s start', async () => {
    const { tx, service } = setupWrites(bkash);
    await service.create('user', {
      bookId: 'book',
      type: 'EXPENSE',
      amount: '50.00',
      date: '2026-12-02T08:29:20.000Z',
      categoryId: 'food',
      paymentMethodId: 'bkash',
    } as CreateTransactionDto);
    expect(tx.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ date: bkash.startsAt }) as unknown,
      }),
    );
  });

  it('rejects moving a row into a wallet before the wallet was added', async () => {
    const { tx, service } = setupWrites(bkash);
    await expect(
      service.update('user', 'transaction', { paymentMethodId: 'bkash' }),
    ).rejects.toThrow("bKash wasn't a wallet");
    expect(tx.bookWallet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          paymentMethodId: 'bkash',
          isMain: false,
        }) as unknown,
      }),
    );
    expect(tx.transaction.update).not.toHaveBeenCalled();
  });

  it('saves a row in the wallet it names, with that wallet’s method', async () => {
    const { tx, service } = setupWrites({
      ...bkash,
      isMain: false,
      paymentMethodId: null,
    } as unknown as typeof bkash);
    await service.create('user', {
      bookId: 'book',
      type: 'EXPENSE',
      amount: '50.00',
      date: '2026-12-02T09:00:00.000Z',
      categoryId: 'food',
      walletId: 'bkash-wallet',
    } as CreateTransactionDto);
    expect(tx.bookWallet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'bkash-wallet', bookId: 'book' },
      }),
    );
    expect(tx.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          walletId: bkash.id,
          paymentMethodId: null,
        }) as unknown,
      }),
    );
  });

  it('saves a row in the main wallet without a wallet id, like every main-wallet row', async () => {
    const { tx, service } = setupWrites({
      ...bkash,
      id: 'city-wallet',
      isMain: true,
      startsAt: null,
      paymentMethodId: null,
    } as unknown as typeof bkash);
    await service.create('user', {
      bookId: 'book',
      type: 'EXPENSE',
      amount: '50.00',
      date: '2020-01-01T09:00:00.000Z',
      categoryId: 'food',
      walletId: 'city-wallet',
    } as CreateTransactionDto);
    expect(tx.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          walletId: null,
          paymentMethodId: null,
        }) as unknown,
      }),
    );
  });

  it('rejects a wallet of another book', async () => {
    const { tx, service } = setupWrites(null);
    await expect(
      service.create('user', {
        bookId: 'book',
        type: 'EXPENSE',
        amount: '50.00',
        date: '2026-12-02T09:00:00.000Z',
        categoryId: 'food',
        walletId: 'other-book-wallet',
      } as CreateTransactionDto),
    ).rejects.toThrow("That wallet isn't in this book");
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('rejects moving a row by wallet id into a wallet before it was added', async () => {
    const { tx, service } = setupWrites({
      ...bkash,
      isMain: false,
      paymentMethodId: null,
    } as unknown as typeof bkash);
    await expect(
      service.update('user', 'transaction', { walletId: 'bkash-wallet' }),
    ).rejects.toThrow("bKash wasn't a wallet");
    expect(tx.transaction.update).not.toHaveBeenCalled();
  });

  it('skips the check when an edit changes neither date nor method', async () => {
    const { tx, service } = setupWrites(bkash);
    await service.update('user', 'transaction', { remark: 'Lunch' });
    expect(tx.bookWallet.findFirst).not.toHaveBeenCalled();
    expect(tx.transaction.update).toHaveBeenCalled();
  });
});
