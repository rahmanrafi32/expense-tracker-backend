import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { WalletService } from './wallet.service';

const STARTS = new Date('2026-12-01T06:00:00.000Z');

type Wallet = {
  bookId: string;
  paymentMethodId: string;
  isMain: boolean;
  isDefault: boolean;
  startsAt: Date | null;
  openingTransactionId: string | null;
};

const bkash = (fields: Partial<Wallet> = {}): Wallet => ({
  bookId: 'book',
  paymentMethodId: 'bkash-method',
  isMain: false,
  isDefault: false,
  startsAt: STARTS,
  openingTransactionId: 'opening',
  ...fields,
});
const main = (): Wallet =>
  bkash({
    paymentMethodId: 'city-method',
    isMain: true,
    isDefault: true,
    startsAt: null,
    openingTransactionId: null,
  });

function setup(
  wallet: Wallet | null,
  { rows = 0, wallets = 2 }: { rows?: number; wallets?: number } = {},
) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'book' }]),
    bookWallet: {
      findFirst: jest
        .fn()
        .mockResolvedValue(wallet ? { bookId: wallet.bookId } : null),
      findUniqueOrThrow: jest.fn().mockResolvedValue(wallet),
      count: jest.fn().mockResolvedValue(wallets),
      delete: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    transaction: {
      count: jest.fn().mockResolvedValue(rows),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  const balance = { updateBookBalance: jest.fn().mockResolvedValue(undefined) };
  return {
    tx,
    balance,
    service: new WalletService(
      prisma as unknown as PrismaService,
      balance as unknown as BalanceService,
    ),
  };
}

describe('WalletService.remove', () => {
  it('rejects a wallet the user does not own', async () => {
    const { service } = setup(null);
    await expect(service.remove('user', 'bkash')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('deletes an unused wallet with its opening row and updates the book', async () => {
    const { tx, balance, service } = setup(bkash());
    await service.remove('user', 'bkash');

    expect(tx.transaction.count).toHaveBeenCalledWith({
      where: { walletId: 'bkash', id: { not: 'opening' } },
    });
    expect(tx.transaction.delete).toHaveBeenCalledWith({
      where: { id: 'opening' },
    });
    expect(tx.bookWallet.delete).toHaveBeenCalledWith({
      where: { id: 'bkash' },
    });
    // The opening row names the wallet, so it goes first.
    expect(tx.transaction.delete.mock.invocationCallOrder[0]).toBeLessThan(
      tx.bookWallet.delete.mock.invocationCallOrder[0],
    );
    expect(balance.updateBookBalance).toHaveBeenCalledWith(tx, 'book');
  });

  it('refuses a wallet with transactions besides its opening balance', async () => {
    const { tx, service } = setup(bkash(), { rows: 1 });
    await expect(service.remove('user', 'bkash')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.bookWallet.delete).not.toHaveBeenCalled();
    expect(tx.transaction.delete).not.toHaveBeenCalled();
  });

  it('hands the default back to the main wallet', async () => {
    const { tx, service } = setup(
      bkash({ isDefault: true, openingTransactionId: null }),
    );
    await service.remove('user', 'bkash');

    expect(tx.bookWallet.updateMany).toHaveBeenCalledWith({
      where: { bookId: 'book', isMain: true },
      data: { isDefault: true },
    });
    expect(tx.transaction.count).toHaveBeenCalledWith({
      where: { walletId: 'bkash' },
    });
  });

  it('deletes the main wallet only when it is the last one, touching no rows', async () => {
    const blocked = setup(main(), { wallets: 2 });
    await expect(blocked.service.remove('user', 'city')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(blocked.tx.bookWallet.delete).not.toHaveBeenCalled();

    const last = setup(main(), { wallets: 1 });
    await last.service.remove('user', 'city');
    expect(last.tx.bookWallet.delete).toHaveBeenCalledWith({
      where: { id: 'city' },
    });
    expect(last.tx.transaction.delete).not.toHaveBeenCalled();
    expect(last.balance.updateBookBalance).not.toHaveBeenCalled();
  });

  it('keeps the last main wallet while the book has transactions', async () => {
    const { tx, service } = setup(main(), { wallets: 1, rows: 3 });
    await expect(service.remove('user', 'city')).rejects.toThrow(
      'The main wallet holds this book’s transactions, so it can’t be deleted. Rename it instead',
    );
    expect(tx.transaction.count).toHaveBeenCalledWith({
      where: { bookId: 'book' },
    });
    expect(tx.bookWallet.delete).not.toHaveBeenCalled();
  });
});
