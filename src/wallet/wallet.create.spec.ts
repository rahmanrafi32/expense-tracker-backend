import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { CreateWalletDto } from './dto/create-wallet.dto';
import { WalletService } from './wallet.service';
import { WalletView } from './wallet.types';

const NOW = new Date('2026-12-02T06:00:00.000Z');
const BOOK = '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a';
const BKASH = '99348009-2d8d-4617-b56a-2871ec12b13d';
const VIEW = { id: 'wallet' } as WalletView;

type Existing = {
  id?: string;
  name: string;
  paymentMethodId: string | null;
  sortOrder: number;
};

function setup({
  existing = [],
  book = true,
  method = true,
}: { existing?: Existing[]; book?: boolean; method?: boolean } = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue(book ? [{ id: BOOK }] : []),
    bookWallet: {
      findMany: jest.fn().mockResolvedValue(existing),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'wallet' }),
      update: jest.fn().mockResolvedValue({ id: 'wallet' }),
    },
    transaction: {
      create: jest.fn().mockResolvedValue({ id: 'opening' }),
    },
  };
  const prisma = {
    paymentMethod: {
      findFirst: jest
        .fn()
        .mockResolvedValue(method ? { id: BKASH, name: 'bKash' } : null),
    },
    bookWallet: { findFirst: jest.fn(), count: jest.fn() },
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  const balance = { updateBookBalance: jest.fn().mockResolvedValue(undefined) };
  const service = new WalletService(
    prisma as unknown as PrismaService,
    balance as unknown as BalanceService,
  );
  const findOne = jest.spyOn(service, 'findOne').mockResolvedValue(VIEW);
  return { tx, prisma, balance, service, findOne };
}

const dto = (fields: Partial<CreateWalletDto> = {}): CreateWalletDto => ({
  bookId: BOOK,
  name: 'bKash',
  ...fields,
});
const city: Existing = {
  name: 'City Bank',
  paymentMethodId: null,
  sortOrder: 0,
};

describe('WalletService.create', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  it("makes the book's first wallet its main and default wallet, with no opening row", async () => {
    const { tx, prisma, balance, service, findOne } = setup();

    await expect(service.create('user', dto())).resolves.toBe(VIEW);

    expect(tx.bookWallet.create).toHaveBeenCalledWith({
      data: {
        id: undefined,
        bookId: BOOK,
        name: 'bKash',
        paymentMethodId: null,
        kind: undefined,
        isMain: true,
        isDefault: true,
        sortOrder: 0,
        startsAt: null,
      },
      select: { id: true },
    });
    expect(tx.transaction.create).not.toHaveBeenCalled();
    expect(balance.updateBookBalance).not.toHaveBeenCalled();
    expect(findOne).toHaveBeenCalledWith('user', 'wallet');
    // Added by name: no payment method is looked up or created.
    expect(prisma.paymentMethod.findFirst).not.toHaveBeenCalled();
  });

  it('stores the kind chosen for the wallet', async () => {
    const { tx, service } = setup();

    await service.create('user', dto({ kind: 'MFS' }));

    expect(tx.bookWallet.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: 'MFS' }) as unknown,
      }),
    );
  });

  it('rejects an opening balance on the first wallet', async () => {
    const { tx, service } = setup();

    await expect(
      service.create('user', dto({ openingBalance: '200' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.bookWallet.create).not.toHaveBeenCalled();
  });

  it('starts a later wallet now and records its opening balance as one neutral row', async () => {
    const { tx, balance, service } = setup({
      existing: [city],
    });

    await service.create('user', dto({ openingBalance: '200.50' }));

    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: {
        bookId: BOOK,
        type: 'OPENING_BALANCE',
        amount: new Prisma.Decimal('200.50'),
        date: NOW,
        paymentMethodId: null,
        walletId: 'wallet',
      },
      select: { id: true },
    });
    expect(tx.bookWallet.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isMain: false,
          isDefault: false,
          sortOrder: 1,
          startsAt: NOW,
        }) as unknown,
      }),
    );
    // The opening row names the wallet, so the wallet is linked to it afterwards.
    expect(tx.bookWallet.update).toHaveBeenCalledWith({
      where: { id: 'wallet' },
      data: { openingTransactionId: 'opening' },
    });
    expect(balance.updateBookBalance).toHaveBeenCalledWith(tx, BOOK);
  });

  it('writes no opening row for a later wallet that starts empty', async () => {
    const { tx, balance, service } = setup({
      existing: [city],
    });

    await service.create('user', dto({ openingBalance: '0' }));

    expect(tx.transaction.create).not.toHaveBeenCalled();
    expect(balance.updateBookBalance).not.toHaveBeenCalled();
    expect(tx.bookWallet.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ startsAt: NOW }) as unknown,
      }),
    );
  });

  it('moves the default to a new wallet added as default', async () => {
    const { tx, service } = setup({
      existing: [city],
    });

    await service.create('user', dto({ isDefault: true }));

    expect(tx.bookWallet.updateMany).toHaveBeenCalledWith({
      where: { bookId: BOOK, isDefault: true },
      data: { isDefault: false },
    });
    expect(tx.bookWallet.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isDefault: true }) as unknown,
      }),
    );
  });

  it('rejects a name already used by a wallet in the book, in any case', async () => {
    const { tx, service } = setup({
      existing: [city, { name: 'bKash', paymentMethodId: null, sortOrder: 1 }],
    });

    await expect(
      service.create('user', dto({ name: 'BKASH' })),
    ).rejects.toEqual(
      new ConflictException('bKash is already a wallet in this book'),
    );
    expect(tx.bookWallet.create).not.toHaveBeenCalled();
  });

  it('still adds a payment method as a wallet named after it (deprecated)', async () => {
    const { tx, service } = setup({ existing: [city] });

    await service.create(
      'user',
      dto({ name: undefined, paymentMethodId: BKASH }),
    );

    expect(tx.bookWallet.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'bKash',
          paymentMethodId: BKASH,
        }) as unknown,
      }),
    );
  });

  it('rejects a payment method that is already a wallet in the book (deprecated)', async () => {
    const { tx, service } = setup({
      existing: [{ name: 'Mobile', paymentMethodId: BKASH, sortOrder: 0 }],
    });

    await expect(
      service.create('user', dto({ name: undefined, paymentMethodId: BKASH })),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.bookWallet.create).not.toHaveBeenCalled();
  });

  it('returns the wallet of a copy of the same create that got the book lock first', async () => {
    const { tx, service, findOne } = setup({
      existing: [
        { id: 'client-id', name: 'bKash', paymentMethodId: null, sortOrder: 0 },
      ],
    });

    await service.create('user', dto({ id: 'client-id' }));

    expect(findOne).toHaveBeenCalledWith('user', 'client-id');
    expect(tx.bookWallet.create).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('rejects a book or payment method the user does not own', async () => {
    const noBook = setup({ book: false });
    await expect(noBook.service.create('user', dto())).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(noBook.tx.bookWallet.create).not.toHaveBeenCalled();

    const noMethod = setup({ method: false });
    await expect(
      noMethod.service.create('user', dto({ paymentMethodId: BKASH })),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(noMethod.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns the wallet already created for a repeated client id', async () => {
    const { prisma, service } = setup();
    prisma.bookWallet.findFirst.mockResolvedValue({ bookId: BOOK });
    const findAll = jest.spyOn(service, 'findAll').mockResolvedValue({
      wallets: [{ ...VIEW, id: 'client-id' }],
      total: '0.00',
    });

    const result = await service.create('user', dto({ id: 'client-id' }));

    expect(result).toEqual({ ...VIEW, id: 'client-id' });
    expect(findAll).toHaveBeenCalledWith('user', {
      bookId: BOOK,
      includeArchived: true,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
