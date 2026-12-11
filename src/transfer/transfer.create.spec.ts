import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { BookType, Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { TransferService } from './transfer.service';

const EXPENSE = '11111111-1111-4111-8111-111111111111';
const UCB = '22222222-2222-4222-8222-222222222222';
const CITY = '33333333-3333-4333-8333-333333333333';
const BKASH = '44444444-4444-4444-8444-444444444444';
const UCB_ACCOUNT = '55555555-5555-4555-8555-555555555555';

const date = '2026-12-02T11:00:00.000Z';

type Book = { id: string; name: string; type: BookType; currency: string };
const expenseBook: Book = {
  id: EXPENSE,
  name: 'Expense',
  type: BookType.OPERATING,
  currency: 'BDT',
};
const ucbBook: Book = {
  id: UCB,
  name: 'UCB tracker',
  type: BookType.ESCROW,
  currency: 'BDT',
};

// Wallets by id. City Bank is the Expense book's main wallet and bKash was added later; UCB is
// the UCB tracker's main wallet. Each still has the payment method older apps send.
const CITY_W = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BKASH_W = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UCB_W = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

type Wallet = {
  id: string;
  bookId: string;
  name: string;
  isMain: boolean;
  startsAt: Date | null;
  archivedAt: Date | null;
  paymentMethodId: string | null;
};
const WALLETS: Record<string, Wallet> = {
  [CITY_W]: {
    id: CITY_W,
    bookId: EXPENSE,
    name: 'City Bank',
    isMain: true,
    startsAt: null,
    archivedAt: null,
    paymentMethodId: CITY,
  },
  [BKASH_W]: {
    id: BKASH_W,
    bookId: EXPENSE,
    name: 'bKash',
    isMain: false,
    startsAt: new Date('2026-11-01T00:00:00.000Z'),
    archivedAt: null,
    paymentMethodId: BKASH,
  },
  [UCB_W]: {
    id: UCB_W,
    bookId: UCB,
    name: 'UCB',
    isMain: true,
    startsAt: null,
    archivedAt: null,
    paymentMethodId: UCB_ACCOUNT,
  },
};

const sameBook: CreateTransferDto = {
  fromBookId: EXPENSE,
  fromWalletId: CITY_W,
  toBookId: EXPENSE,
  toWalletId: BKASH_W,
  amount: '2000.00',
  date,
};
const toUcb: CreateTransferDto = {
  ...sameBook,
  toBookId: UCB,
  toWalletId: UCB_W,
};

function setup({
  books = [expenseBook, ucbBook],
  wallets = {},
}: {
  books?: Book[];
  /** Changes to the wallets above; null removes one. */
  wallets?: Record<string, Partial<Wallet> | null>;
} = {}) {
  const calls: string[] = [];
  const all = Object.values(WALLETS).flatMap((wallet) => {
    const change = wallets[wallet.id];
    return change === null ? [] : [{ ...wallet, ...change }];
  });
  const tx = {
    $queryRaw: jest.fn().mockImplementation(() => {
      calls.push('lock');
      return Promise.resolve(books);
    }),
    bookWallet: {
      // Found by id (current apps) or by payment method (older apps), always within the book.
      findFirst: jest
        .fn()
        .mockImplementation(
          (args: {
            where: { id?: string; bookId: string; paymentMethodId?: string };
          }) => {
            const { id, bookId, paymentMethodId } = args.where;
            return Promise.resolve(
              all.find(
                (wallet) =>
                  wallet.bookId === bookId &&
                  (id
                    ? wallet.id === id
                    : wallet.paymentMethodId === paymentMethodId),
              ) ?? null,
            );
          },
        ),
    },
    category: { findFirst: jest.fn().mockResolvedValue({ id: 'fees' }) },
    transfer: {
      create: jest.fn().mockResolvedValue({ id: 'transfer' }),
      update: jest.fn().mockResolvedValue({}),
    },
    transaction: {
      create: jest
        .fn()
        .mockImplementation((args: { data: { type: string } }) =>
          Promise.resolve({ id: args.data.type.toLowerCase() }),
        ),
    },
  };
  const stored = {
    id: 'transfer',
    fromBookId: EXPENSE,
    toBookId: EXPENSE,
    fromPaymentMethodId: CITY,
    toPaymentMethodId: BKASH,
    fromWalletId: CITY_W,
    toWalletId: BKASH_W,
    deletedFromBookName: null,
    deletedToBookName: null,
    deletedFromWalletName: null,
    deletedToWalletName: null,
    amount: new Prisma.Decimal('2000'),
    fee: new Prisma.Decimal('0'),
    date: new Date(date),
    remark: null,
    createdAt: new Date(date),
    fromBook: { name: 'Expense' },
    toBook: { name: 'Expense' },
    fromPaymentMethod: { name: 'City Bank' },
    toPaymentMethod: { name: 'bKash' },
    fromWallet: { name: 'City Bank' },
    toWallet: { name: 'bKash' },
    legs: [],
  };
  const prisma = {
    $transaction: jest.fn(
      (run: (client: Prisma.TransactionClient) => Promise<unknown>) =>
        run(tx as unknown as Prisma.TransactionClient),
    ),
    transfer: {
      findFirst: jest.fn().mockResolvedValue(stored),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const balance = {
    updateBookBalance: jest.fn().mockImplementation((_tx, bookId: string) => {
      calls.push(`balance:${bookId === EXPENSE ? 'expense' : 'ucb'}`);
      return Promise.resolve();
    }),
  };
  const allocation = {
    allocate: jest.fn().mockImplementation(() => {
      calls.push('allocate');
      return Promise.resolve();
    }),
    consumeUnallocated: jest.fn().mockResolvedValue(undefined),
  };
  const service = new TransferService(
    prisma as unknown as PrismaService,
    balance as unknown as BalanceService,
    allocation as unknown as AllocationService,
  );
  return { tx, prisma, balance, allocation, service, calls };
}

const created = (tx: ReturnType<typeof setup>['tx']) =>
  (
    tx.transaction.create.mock.calls as [{ data: Record<string, unknown> }][]
  ).map(([args]) => args.data);

describe('POST /transfers', () => {
  it('moves money between two wallets of one book without income, spending or allocation', async () => {
    const { tx, service, allocation, balance } = setup();
    const result = await service.create('user', {
      ...sameBook,
      remark: '  Weekly top-up ',
    });

    expect(tx.transfer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user',
        fromBookId: EXPENSE,
        toBookId: EXPENSE,
        remark: 'Weekly top-up',
      }) as unknown,
    });
    expect(created(tx)).toEqual([
      expect.objectContaining({
        bookId: EXPENSE,
        type: 'TRANSFER_OUT',
        paymentMethodId: CITY,
        // The main wallet's rows have no wallet id, like every main-wallet row.
        walletId: null,
        transferId: 'transfer',
        date: new Date(date),
      }),
      expect.objectContaining({
        bookId: EXPENSE,
        type: 'TRANSFER_IN',
        paymentMethodId: BKASH,
        walletId: BKASH_W,
        transferId: 'transfer',
      }),
    ]);
    expect(tx.transfer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromWalletId: CITY_W,
        toWalletId: BKASH_W,
      }) as unknown,
    });
    expect(allocation.allocate).not.toHaveBeenCalled();
    expect(allocation.consumeUnallocated).not.toHaveBeenCalled();
    expect(balance.updateBookBalance).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      id: 'transfer',
      amount: '2000.00',
      fee: '0.00',
      from: { bookName: 'Expense', walletName: 'City Bank' },
      to: { bookName: 'Expense', walletName: 'bKash' },
    });
  });

  it('allocates money arriving in an ESCROW book, like income', async () => {
    const { service, allocation, calls } = setup();
    await service.create('user', toUcb);

    expect(allocation.allocate).toHaveBeenCalledWith(
      expect.anything(),
      UCB,
      new Prisma.Decimal('2000'),
      new Date(date),
      'Automatic allocation for transfer from Expense',
      'transfer_in',
      { walletId: null, paymentMethodId: UCB_ACCOUNT },
    );
    expect(allocation.consumeUnallocated).not.toHaveBeenCalled();
    expect(calls).toEqual([
      'lock',
      'balance:ucb',
      'allocate',
      'balance:expense',
    ]);
  });

  it('skips the allocation when asked', async () => {
    const { service, allocation, balance } = setup();
    await service.create('user', { ...toUcb, autoAllocate: false });
    expect(allocation.allocate).not.toHaveBeenCalled();
    expect(balance.updateBookBalance).toHaveBeenCalledTimes(2);
  });

  it('uses unallocated money when it leaves an ESCROW book, like an expense', async () => {
    const { service, allocation } = setup();
    await service.create('user', {
      fromBookId: UCB,
      fromWalletId: UCB_W,
      toBookId: EXPENSE,
      toWalletId: CITY_W,
      amount: '500.00',
      date,
    });
    expect(allocation.consumeUnallocated).toHaveBeenCalledWith(
      expect.anything(),
      UCB,
      new Prisma.Decimal('500'),
      'transfer_out',
    );
    expect(allocation.allocate).not.toHaveBeenCalled();
  });

  it('records a fee as a "Fees & charges" expense from the source wallet', async () => {
    const { tx, service, allocation } = setup();
    await service.create('user', { ...toUcb, fee: '10.00' });

    expect(created(tx)[2]).toEqual(
      expect.objectContaining({
        bookId: EXPENSE,
        type: 'EXPENSE',
        amount: new Prisma.Decimal('10'),
        categoryId: 'fees',
        paymentMethodId: CITY,
        remark: 'Transfer fee · City Bank → UCB',
        date: new Date(date),
      }),
    );
    expect(created(tx)[2]).not.toHaveProperty('transferId');
    expect(tx.transfer.update).toHaveBeenCalledWith({
      where: { id: 'transfer' },
      data: { feeTransactionId: 'expense' },
    });
    expect(allocation.consumeUnallocated).toHaveBeenCalledWith(
      expect.anything(),
      EXPENSE,
      new Prisma.Decimal('10'),
      'expense',
    );
  });

  it('writes no fee row for a zero fee', async () => {
    const { tx, service } = setup();
    await service.create('user', { ...sameBook, fee: '0' });
    expect(created(tx)).toHaveLength(2);
    expect(tx.transfer.update).not.toHaveBeenCalled();
  });

  it.each<[string, CreateTransferDto]>([
    ['a zero amount', { ...sameBook, amount: '0.00' }],
    ['a side without a wallet', { ...sameBook, toWalletId: undefined }],
  ])('rejects %s before writing anything', async (_, dto) => {
    const { prisma, service } = setup();
    await expect(service.create('user', dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a book the user does not own', async () => {
    const { tx, service } = setup({ books: [expenseBook] });
    await expect(service.create('user', toUcb)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.transfer.create).not.toHaveBeenCalled();
  });

  it('rejects books in different currencies', async () => {
    const { tx, service } = setup({
      books: [expenseBook, { ...ucbBook, currency: 'USD' }],
    });
    await expect(service.create('user', toUcb)).rejects.toThrow(
      'same currency',
    );
    expect(tx.transfer.create).not.toHaveBeenCalled();
  });

  it('rejects the same wallet on both sides', async () => {
    const { tx, service } = setup();
    await expect(
      service.create('user', { ...sameBook, toWalletId: CITY_W }),
    ).rejects.toThrow('Pick two different wallets');
    expect(tx.transfer.create).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<Wallet> | null, string]>([
    ['not in the book', null, "That wallet isn't in Expense"],
    ['archived', { archivedAt: new Date() }, 'bKash is archived in Expense'],
  ])('rejects a side that is %s', async (_, wallet, message) => {
    const { tx, service } = setup({ wallets: { [BKASH_W]: wallet } });
    await expect(service.create('user', sameBook)).rejects.toThrow(message);
    expect(tx.transfer.create).not.toHaveBeenCalled();
  });

  it('rejects a side whose wallet did not exist yet on the transfer date', async () => {
    const { tx, service } = setup({
      wallets: {
        [BKASH_W]: { startsAt: new Date('2026-12-02T12:00:00.000Z') },
      },
    });
    await expect(service.create('user', sameBook)).rejects.toThrow(
      "bKash wasn't a wallet",
    );
    expect(tx.transfer.create).not.toHaveBeenCalled();
  });

  it('dates a transfer recorded just before its wallet started at the wallet’s start', async () => {
    // bKash was added 40 seconds after the phone's time for the transfer.
    const startsAt = new Date('2026-12-02T11:00:40.000Z');
    const { tx, service } = setup({ wallets: { [BKASH_W]: { startsAt } } });
    await service.create('user', sameBook);
    expect(tx.transfer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ date: startsAt }) as unknown,
    });
    expect(created(tx).map((row) => row.date)).toEqual([startsAt, startsAt]);
  });

  it('still takes payment methods from apps from before wallet ids', async () => {
    const { tx, service } = setup();
    await service.create('user', {
      fromBookId: EXPENSE,
      fromPaymentMethodId: CITY,
      toBookId: EXPENSE,
      toPaymentMethodId: BKASH,
      amount: '2000.00',
      date,
    });
    expect(tx.transfer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromWalletId: CITY_W,
        fromPaymentMethodId: CITY,
        toWalletId: BKASH_W,
        toPaymentMethodId: BKASH,
      }) as unknown,
    });
    expect(created(tx).map((row) => row.walletId)).toEqual([null, BKASH_W]);
  });

  it('saves a transfer between wallets without payment methods', async () => {
    const { tx, service } = setup({
      wallets: {
        [CITY_W]: { paymentMethodId: null },
        [BKASH_W]: { paymentMethodId: null },
      },
    });
    await service.create('user', sameBook);
    expect(tx.transfer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromPaymentMethodId: null,
        toPaymentMethodId: null,
      }) as unknown,
    });
  });

  it('returns the existing transfer when the same client id is sent again', async () => {
    const { prisma, service } = setup();
    const result = await service.create('user', {
      ...sameBook,
      id: '66666666-6666-4666-8666-666666666666',
    });
    expect(result.id).toBe('transfer');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a client id used by another record', async () => {
    const { prisma, service } = setup();
    prisma.transfer.findFirst.mockResolvedValue(null);
    prisma.transfer.count.mockResolvedValue(1);
    await expect(
      service.create('user', {
        ...sameBook,
        id: '66666666-6666-4666-8666-666666666666',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('validates amounts and requires a timestamp with a time zone', async () => {
    const errors = async (patch: Record<string, unknown>) =>
      (
        await validate(
          plainToInstance(CreateTransferDto, { ...sameBook, ...patch }),
        )
      ).map((error) => error.property);

    expect(await errors({})).toEqual([]);
    expect(await errors({ fee: '10.00', remark: 'NPSB' })).toEqual([]);
    expect(await errors({ amount: '-1' })).toEqual(['amount']);
    expect(await errors({ fee: '1.234' })).toEqual(['fee']);
    expect(await errors({ fee: '-1.00' })).toEqual(['fee']);
    expect(await errors({ date: '2026-12-02' })).toEqual(['date']);
    expect(await errors({ toBookId: 'ucb' })).toEqual(['toBookId']);
  });
});
