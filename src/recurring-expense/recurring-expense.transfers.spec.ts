import { BadRequestException } from '@nestjs/common';
import { Prisma, RecurringKind } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { TransferService } from '../transfer/transfer.service';
import { CreateRecurringExpenseDto } from './dto/create-recurring-expense';
import { RecurringExpenseService } from './recurring-expense.service';

const EXPENSE = '11111111-1111-4111-8111-111111111111';
const UCB = '22222222-2222-4222-8222-222222222222';
const CITY_W = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UCB_W = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

type Target = {
  id: string;
  name: string;
  bookId: string;
  isMain: boolean;
  archivedAt: Date | null;
  book: { name: string; currency: string };
};

const ucbWallet: Target = {
  id: UCB_W,
  name: 'UCB',
  bookId: UCB,
  isMain: true,
  archivedAt: null,
  book: { name: 'UCB tracker', currency: 'BDT' },
};

/** The ৳13,200 a month the Expense book sets aside in UCB tracker. */
const savings = {
  id: 'savings',
  bookId: EXPENSE,
  name: 'Insurance savings',
  amount: new Prisma.Decimal('13200'),
  kind: RecurringKind.TRANSFER,
  frequency: 'MONTHLY' as const,
  nextDueDate: new Date('2026-12-05T06:00:00.000Z'),
  categoryId: null,
  paymentMethodId: null,
  walletId: null,
  transferToWalletId: UCB_W,
  transferToWallet: { id: UCB_W, bookId: UCB },
  sinkingFund: null,
};

type SetupOptions = {
  /** The recurring payment as stored. */
  stored?: Record<string, unknown>;
  /** What looking up the target wallet finds. */
  target?: Target | null;
  /** The book's main wallet. */
  mainWallet?: { id: string } | null;
};

function setup({
  stored = savings,
  target = ucbWallet,
  mainWallet = { id: CITY_W },
}: SetupOptions = {}) {
  const tx = {
    book: { findFirst: jest.fn().mockResolvedValue({ currency: 'BDT' }) },
    bookWallet: {
      // The main wallet is found by `isMain`; any other wallet by id, among the user's wallets
      // (the target check) or within one book (placing a row).
      findFirst: jest.fn(
        (args: { where: { isMain?: boolean; bookId?: string } }) => {
          if (args.where.isMain) return Promise.resolve(mainWallet);
          const inBook =
            !args.where.bookId || target?.bookId === args.where.bookId;
          return Promise.resolve(inBook ? target : null);
        },
      ),
    },
    reccuringExpenses: {
      create: jest.fn().mockResolvedValue({ id: 'created' }),
      update: jest.fn((args: { data: object }) =>
        Promise.resolve({ ...stored, ...args.data }),
      ),
    },
    sinkingFund: { create: jest.fn(), update: jest.fn() },
    transaction: { create: jest.fn() },
    premium: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const prisma = {
    ...tx,
    book: {
      findFirst: jest.fn().mockResolvedValue({ id: EXPENSE, currency: 'BDT' }),
    },
    category: { findFirst: jest.fn() },
    reccuringExpenses: {
      ...tx.reccuringExpenses,
      findFirst: jest.fn().mockResolvedValue(stored),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ ...stored, category: null, paymentMethod: null }),
      count: jest.fn().mockResolvedValue(0),
    },
    $transaction: jest.fn(
      (run: (client: Prisma.TransactionClient) => Promise<unknown>) =>
        run(tx as unknown as Prisma.TransactionClient),
    ),
  };
  // `checkTransferTarget` runs on the transaction client while creating, on the plain client
  // while updating; both look up the same rows.
  prisma.bookWallet = tx.bookWallet;
  const transfers = { createInTx: jest.fn().mockResolvedValue('transfer') };
  const allocation = { reconcileBook: jest.fn() };
  const service = new RecurringExpenseService(
    prisma as unknown as PrismaService,
    { updateBookBalance: jest.fn() } as unknown as BalanceService,
    allocation as unknown as AllocationService,
    transfers as unknown as TransferService,
  );
  return { tx, prisma, transfers, allocation, service };
}

/** The `data` of the first create or update call on a mocked model. */
function savedData(mock: jest.Mock): unknown {
  const [args] = mock.mock.calls[0] as [{ data: unknown }];
  return args.data;
}

const createSavings: CreateRecurringExpenseDto = {
  bookId: EXPENSE,
  name: 'Insurance savings',
  amount: '13200',
  kind: RecurringKind.TRANSFER,
  transferToWalletId: UCB_W,
  frequency: 'MONTHLY',
  nextDueDate: new Date('2026-12-05T06:00:00.000Z'),
};

describe('Recurring transfers', () => {
  describe('validation', () => {
    const errorsOf = async (body: object) =>
      (await validate(plainToInstance(CreateRecurringExpenseDto, body))).map(
        (error) => error.property,
      );
    const base = {
      bookId: EXPENSE,
      name: 'Insurance savings',
      amount: '13200',
      frequency: 'MONTHLY',
      nextDueDate: '2026-12-05T06:00:00.000Z',
    };

    it('needs a target wallet, not a category, for a transfer', async () => {
      expect(
        await errorsOf({
          ...base,
          kind: 'TRANSFER',
          transferToWalletId: UCB_W,
        }),
      ).toEqual([]);
      expect(await errorsOf({ ...base, kind: 'TRANSFER' })).toEqual([
        'transferToWalletId',
      ]);
    });

    it('still needs a category for a bill', async () => {
      expect(await errorsOf(base)).toEqual(['categoryId']);
    });
  });

  describe('create', () => {
    it('saves a transfer with its target, no category and never a sinking fund', async () => {
      const { tx, prisma, service } = setup();
      await service.create('user', { ...createSavings, frequency: 'YEARLY' });

      expect(prisma.category.findFirst).not.toHaveBeenCalled();
      expect(savedData(tx.reccuringExpenses.create)).toMatchObject({
        kind: RecurringKind.TRANSFER,
        transferToWalletId: UCB_W,
        categoryId: null,
        walletId: null,
      });
      expect(tx.sinkingFund.create).not.toHaveBeenCalled();
    });

    it.each([
      [
        'is not one of the user’s wallets',
        null,
        "That wallet isn't one of yours",
      ],
      [
        'is archived',
        { ...ucbWallet, archivedAt: new Date() },
        'UCB is archived in UCB tracker',
      ],
      [
        'is in a book with another currency',
        { ...ucbWallet, book: { name: 'Dollar savings', currency: 'USD' } },
        'Dollar savings uses USD',
      ],
      [
        'is the wallet it is paid from',
        { ...ucbWallet, id: CITY_W, bookId: EXPENSE },
        'a different wallet',
      ],
    ])('refuses a target that %s', async (_case, target, message) => {
      const { tx, service } = setup({ target });
      await expect(service.create('user', createSavings)).rejects.toThrow(
        message,
      );
      expect(tx.reccuringExpenses.create).not.toHaveBeenCalled();
    });
  });

  describe('mark paid', () => {
    it('records a transfer from the main wallet and moves the due date on', async () => {
      const { tx, transfers, service } = setup();
      const before = Date.now();
      await service.markPaid('user', 'savings');

      expect(transfers.createInTx).toHaveBeenCalledWith(
        tx,
        'user',
        expect.objectContaining({
          fromBookId: EXPENSE,
          fromWalletId: CITY_W,
          toBookId: UCB,
          toWalletId: UCB_W,
          amount: '13200.00',
          remark: 'Insurance savings',
        }),
        { recurringExpenseId: 'savings' },
      );
      const [, , dto] = transfers.createInTx.mock.calls[0] as [
        unknown,
        unknown,
        { date: string },
      ];
      expect(Date.parse(dto.date)).toBeGreaterThanOrEqual(before);
      // No expense row: the transfer is neither income nor spending.
      expect(tx.transaction.create).not.toHaveBeenCalled();
      expect(tx.reccuringExpenses.update).toHaveBeenCalledWith({
        where: { id: 'savings' },
        data: {
          status: 'PAID',
          nextDueDate: new Date('2027-01-05T06:00:00.000Z'),
        },
      });
    });

    it('pays from the payment’s own wallet when it has one', async () => {
      const { transfers, service } = setup({
        stored: { ...savings, walletId: 'bkash-wallet' },
      });
      await service.markPaid('user', 'savings');
      expect(transfers.createInTx).toHaveBeenCalledWith(
        expect.anything(),
        'user',
        expect.objectContaining({ fromWalletId: 'bkash-wallet' }),
        { recurringExpenseId: 'savings' },
      );
    });

    it('asks for a new target when the wallet it went to was deleted', async () => {
      const { prisma, transfers, service } = setup({
        stored: {
          ...savings,
          transferToWalletId: null,
          transferToWallet: null,
        },
      });
      await expect(service.markPaid('user', 'savings')).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(transfers.createInTx).not.toHaveBeenCalled();
    });

    it('does not move the due date when the transfer is refused', async () => {
      const { tx, transfers, service } = setup();
      transfers.createInTx.mockRejectedValue(
        new BadRequestException('UCB is archived in UCB tracker'),
      );
      await expect(service.markPaid('user', 'savings')).rejects.toThrow(
        'UCB is archived',
      );
      expect(tx.reccuringExpenses.update).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    const yearlyBill = {
      ...savings,
      kind: RecurringKind.EXPENSE,
      frequency: 'YEARLY' as const,
      categoryId: 'insurance',
      transferToWalletId: null,
      transferToWallet: null,
      sinkingFund: {
        id: 'fund',
        targetAmount: new Prisma.Decimal('158400'),
        savedAmount: new Prisma.Decimal('26400'),
        deadline: new Date('2027-03-05T06:00:00.000Z'),
      },
    };

    it('turns a bill into a transfer: no category, and its sinking fund is let go', async () => {
      const { tx, service } = setup({ stored: yearlyBill });
      await service.update('user', 'savings', {
        kind: RecurringKind.TRANSFER,
        transferToWalletId: UCB_W,
        amount: '13200',
      });

      expect(savedData(tx.reccuringExpenses.update)).toMatchObject({
        kind: RecurringKind.TRANSFER,
        categoryId: null,
        transferToWalletId: UCB_W,
      });
      expect(tx.sinkingFund.update).toHaveBeenCalledWith({
        where: { id: 'fund' },
        data: { recurringExpenseId: null },
      });
      expect(tx.sinkingFund.create).not.toHaveBeenCalled();
    });

    it('needs a category to turn a transfer back into a bill', async () => {
      const { tx, service } = setup();
      await expect(
        service.update('user', 'savings', { kind: RecurringKind.EXPENSE }),
      ).rejects.toThrow('Choose a category');
      expect(tx.reccuringExpenses.update).not.toHaveBeenCalled();
    });

    it('checks the target again when the wallet it is paid from changes', async () => {
      const { service } = setup({ target: { ...ucbWallet, isMain: false } });
      await expect(
        service.update('user', 'savings', { walletId: UCB_W }),
      ).rejects.toThrow("That wallet isn't in this book");
    });
  });
});
