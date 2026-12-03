import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { BookService } from './book.service';
import { CreateBookDto } from './dto/create-book.dto';

const USER = '0b6c3d4e-5f60-4a1b-8c2d-3e4f5a6b7c8d';
const CREATED = new Date('2026-12-03T06:00:00.000Z');

function setup({ walletFails = false } = {}) {
  const book = { id: 'book', createdAt: CREATED };
  const tx = {
    book: {
      create: jest.fn().mockResolvedValue(book),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ ...book, bookTotalAmount: '50000.00' }),
    },
    bookWallet: {
      create: walletFails
        ? jest.fn().mockRejectedValue(new Error('wallet failed'))
        : jest.fn().mockResolvedValue({ id: 'main' }),
      update: jest.fn().mockResolvedValue({}),
    },
    transaction: { create: jest.fn().mockResolvedValue({ id: 'opening' }) },
  };
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ id: USER }) },
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  const balance = { updateBookBalance: jest.fn().mockResolvedValue(undefined) };
  const service = new BookService(
    prisma as unknown as PrismaService,
    balance as unknown as BalanceService,
  );
  return { tx, prisma, balance, service };
}

const dto = (mainWallet: CreateBookDto['mainWallet']): CreateBookDto => ({
  name: 'Expense',
  mainWallet,
});

describe('BookService.create', () => {
  it('creates the book and its main wallet in one transaction', async () => {
    const { tx, prisma, balance, service } = setup();

    await service.create(USER, dto({ name: 'City Bank', kind: 'BANK' }));

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.bookWallet.create).toHaveBeenCalledWith({
      data: {
        bookId: 'book',
        name: 'City Bank',
        kind: 'BANK',
        isMain: true,
        isDefault: true,
        sortOrder: 0,
      },
      select: { id: true },
    });
    // No opening balance: no row, and the new book stays at zero.
    expect(tx.transaction.create).not.toHaveBeenCalled();
    expect(balance.updateBookBalance).not.toHaveBeenCalled();
  });

  it('records an opening balance as a neutral row in the main wallet', async () => {
    const { tx, balance, service } = setup();

    const book = await service.create(
      USER,
      dto({ name: 'City Bank', openingBalance: '50000.00' }),
    );

    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: {
        bookId: 'book',
        type: 'OPENING_BALANCE',
        amount: new Prisma.Decimal('50000'),
        date: CREATED,
        walletId: 'main',
      },
      select: { id: true },
    });
    expect(tx.bookWallet.update).toHaveBeenCalledWith({
      where: { id: 'main' },
      data: { openingTransactionId: 'opening' },
    });
    expect(balance.updateBookBalance).toHaveBeenCalledWith(tx, 'book');
    expect(book).toMatchObject({ bookTotalAmount: '50000.00' });
  });

  it('fails as a whole when the wallet cannot be created', async () => {
    const { service } = setup({ walletFails: true });
    await expect(
      service.create(USER, dto({ name: 'City Bank' })),
    ).rejects.toThrow('wallet failed');
  });
});

describe('Book ownership', () => {
  it('gives a new book to the signed-in user, not a userId in the body', async () => {
    const { tx, prisma, service } = setup();
    await service.create(USER, {
      ...dto({ name: 'City Bank' }),
      userId: '11111111-2222-4333-8444-555555555555',
    });
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: USER },
    });
    expect(tx.book.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: USER }) as unknown,
    });
  });

  it('reports another user’s book as not found', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const service = new BookService(
      { book: { findFirst } } as unknown as PrismaService,
      {} as BalanceService,
    );
    await expect(service.findOwned('book', USER)).rejects.toThrow(
      'Book with id book not found',
    );
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'book', userId: USER },
    });
  });
});

describe('CreateBookDto', () => {
  const check = async (body: object) =>
    (await validate(plainToInstance(CreateBookDto, body))).map(
      (error) => error.property,
    );

  it('requires the main wallet with a name', async () => {
    const base = { name: 'Expense' };
    expect(await check(base)).toEqual(['mainWallet']);
    expect(await check({ ...base, mainWallet: { name: '  ' } })).toEqual([
      'mainWallet',
    ]);
    expect(
      await check({
        ...base,
        mainWallet: { name: 'City Bank', kind: 'BANK', openingBalance: '-1' },
      }),
    ).toEqual(['mainWallet']);
    expect(
      await check({
        ...base,
        mainWallet: { name: 'City Bank', openingBalance: '50000.50' },
      }),
    ).toEqual([]);
  });
});
