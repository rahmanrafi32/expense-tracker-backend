import { Prisma } from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { TransferService } from '../transfer/transfer.service';
import { EmergencyEntryType } from './dto/create-emergency-fund.dto';
import { EmergencyService } from './emergency-funds.service';

describe('Emergency entries and wallets', () => {
  function setup(wallet: unknown) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'book' }]),
      category: { findFirst: jest.fn().mockResolvedValue({ id: 'medical' }) },
      paymentMethod: {
        findFirst: jest.fn().mockResolvedValue({ id: 'bkash' }),
      },
      bookWallet: { findFirst: jest.fn().mockResolvedValue(wallet) },
      emergencyFund: { create: jest.fn() },
      transaction: { create: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn(
        (run: (client: Prisma.TransactionClient) => Promise<unknown>) =>
          run(tx as unknown as Prisma.TransactionClient),
      ),
    };
    const service = new EmergencyService(
      prisma as unknown as PrismaService,
      { updateBookBalance: jest.fn() } as unknown as BalanceService,
      {} as TransferService,
    );
    return { tx, service };
  }

  it('rejects an entry dated before its wallet started', async () => {
    const { tx, service } = setup({
      startsAt: new Date('2026-12-02T08:30:00.000Z'),
      name: 'bKash',
    });
    await expect(
      service.create('user', {
        bookId: 'book',
        categoryId: 'medical',
        paymentMethodId: 'bkash',
        type: EmergencyEntryType.WITHDRAWAL,
        amount: '500.00',
        remark: 'Doctor',
        date: '2026-12-02T04:00:00.000Z',
      }),
    ).rejects.toThrow("bKash wasn't a wallet");
    expect(tx.bookWallet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          bookId: 'book',
          paymentMethodId: 'bkash',
          isMain: false,
        }) as unknown,
      }),
    );
    expect(tx.emergencyFund.create).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });
});
