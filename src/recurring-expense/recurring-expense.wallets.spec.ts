import { Prisma } from '@prisma/client';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { TransferService } from '../transfer/transfer.service';
import { RecurringExpenseService } from './recurring-expense.service';

describe('Marking a bill paid with wallets', () => {
  function setup(wallet: unknown) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      book: { findFirst: jest.fn().mockResolvedValue({ id: 'book' }) },
      premium: { findUnique: jest.fn().mockResolvedValue(null) },
      bookWallet: { findFirst: jest.fn().mockResolvedValue(wallet) },
      reccuringExpenses: { update: jest.fn() },
      transaction: { create: jest.fn() },
    };
    const prisma = {
      reccuringExpenses: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'internet',
          bookId: 'book',
          name: 'Internet',
          amount: new Prisma.Decimal('1200'),
          frequency: 'MONTHLY',
          nextDueDate: new Date('2026-12-10T00:00:00Z'),
          categoryId: 'bills',
          paymentMethodId: 'bkash',
          walletId: 'bkash-wallet',
          sinkingFund: null,
        }),
      },
      $transaction: jest.fn(
        (run: (client: Prisma.TransactionClient) => Promise<unknown>) =>
          run(tx as unknown as Prisma.TransactionClient),
      ),
    };
    const service = new RecurringExpenseService(
      prisma as unknown as PrismaService,
      {} as BalanceService,
      {} as AllocationService,
      {} as TransferService,
    );
    return { tx, service };
  }

  it('refuses to pay from an archived wallet', async () => {
    const { tx, service } = setup({
      id: 'bkash-wallet',
      isMain: false,
      paymentMethodId: 'bkash',
      startsAt: new Date('2026-11-01T00:00:00Z'),
      archivedAt: new Date('2026-11-20T00:00:00Z'),
      name: 'bKash',
    });
    await expect(service.markPaid('user', 'internet')).rejects.toThrow(
      'bKash is archived in this book',
    );
    expect(tx.bookWallet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'bkash-wallet', bookId: 'book' },
      }),
    );
    expect(tx.reccuringExpenses.update).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });
});
