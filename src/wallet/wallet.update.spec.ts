import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { WalletService } from './wallet.service';
import { WalletView } from './wallet.types';

const STARTS = new Date('2026-12-01T06:00:00.000Z');
const VIEW = { id: 'bkash' } as WalletView;

type Wallet = {
  id: string;
  bookId: string;
  paymentMethodId: string;
  isMain: boolean;
  isDefault: boolean;
  startsAt: Date | null;
  archivedAt: Date | null;
  openingTransactionId: string | null;
};

const bkash = (fields: Partial<Wallet> = {}): Wallet => ({
  id: 'bkash',
  bookId: 'book',
  paymentMethodId: 'bkash-method',
  isMain: false,
  isDefault: false,
  startsAt: STARTS,
  archivedAt: null,
  openingTransactionId: 'opening',
  ...fields,
});
const main = (fields: Partial<Wallet> = {}) =>
  bkash({
    id: 'city',
    paymentMethodId: 'city-method',
    isMain: true,
    isDefault: true,
    startsAt: null,
    openingTransactionId: null,
    ...fields,
  });

function setup(wallet: Wallet | null, balance = '0') {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'book' }]),
    bookWallet: {
      findFirst: jest
        .fn()
        .mockResolvedValue(wallet ? { bookId: wallet.bookId } : null),
      findUniqueOrThrow: jest.fn().mockResolvedValue(wallet),
      // The book's other wallets, for the name check.
      findMany: jest.fn().mockResolvedValue([{ name: 'City Bank' }]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    transaction: {
      groupBy: jest.fn().mockResolvedValue([
        {
          type: 'OPENING_BALANCE',
          _sum: { amount: new Prisma.Decimal(balance) },
        },
      ]),
      create: jest.fn().mockResolvedValue({ id: 'new-opening' }),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  const balanceService = {
    updateBookBalance: jest.fn().mockResolvedValue(undefined),
  };
  const service = new WalletService(
    prisma as unknown as PrismaService,
    balanceService as unknown as BalanceService,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue(VIEW);
  return { tx, balance: balanceService, service };
}

const walletUpdate = (tx: ReturnType<typeof setup>['tx']) =>
  (tx.bookWallet.update.mock.calls as [{ data: Record<string, unknown> }][])
    .map(([args]) => args)
    .find((args) => 'isDefault' in args.data)?.data;

describe('WalletService.update', () => {
  it('rejects a wallet the user does not own', async () => {
    const { service } = setup(null);
    await expect(
      service.update('user', 'bkash', { sortOrder: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('rename', () => {
    it('renames the wallet in this book only', async () => {
      const { tx, service } = setup(main());
      await service.update('user', 'city', { name: 'Salary account' });

      expect(tx.bookWallet.findMany).toHaveBeenCalledWith({
        where: { bookId: 'book', id: { not: 'city' } },
        select: { name: true },
      });
      expect(walletUpdate(tx)?.name).toBe('Salary account');
    });

    it('refuses a name another wallet in the book has, in any case', async () => {
      const { tx, service } = setup(bkash());
      await expect(
        service.update('user', 'bkash', { name: 'city bank' }),
      ).rejects.toEqual(
        new ConflictException('City Bank is already a wallet in this book'),
      );
      expect(tx.bookWallet.update).not.toHaveBeenCalled();
    });
  });

  it('changes the sort order', async () => {
    const { tx, service } = setup(bkash());
    await expect(
      service.update('user', 'bkash', { sortOrder: 3 }),
    ).resolves.toBe(VIEW);
    expect(walletUpdate(tx)).toMatchObject({ sortOrder: 3, isDefault: false });
  });

  it('changes the kind', async () => {
    const { tx, service } = setup(main());
    await service.update('user', 'city', { kind: 'BANK' });
    expect(walletUpdate(tx)).toMatchObject({ kind: 'BANK' });
  });

  describe('default', () => {
    it('makes a wallet the only default', async () => {
      const { tx, service } = setup(bkash());
      await service.update('user', 'bkash', { isDefault: true });

      expect(tx.bookWallet.updateMany).toHaveBeenCalledWith({
        where: { bookId: 'book', isDefault: true },
        data: { isDefault: false },
      });
      expect(walletUpdate(tx)).toMatchObject({ isDefault: true });
    });

    it('hands the default back to the main wallet', async () => {
      const { tx, service } = setup(bkash({ isDefault: true }));
      await service.update('user', 'bkash', { isDefault: false });

      expect(tx.bookWallet.updateMany).toHaveBeenCalledWith({
        where: { bookId: 'book', isMain: true },
        data: { isDefault: true },
      });
      expect(walletUpdate(tx)).toMatchObject({ isDefault: false });
    });

    it('keeps the main wallet default until another wallet takes over', async () => {
      const { service } = setup(main());
      await expect(
        service.update('user', 'city', { isDefault: false }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('does not make an archived wallet the default', async () => {
      const { service } = setup(bkash({ archivedAt: new Date() }));
      await expect(
        service.update('user', 'bkash', { isDefault: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('archive', () => {
    it('archives a non-main wallet at a zero balance', async () => {
      const { tx, service } = setup(bkash(), '0');
      await service.update('user', 'bkash', { archived: true });

      expect(tx.transaction.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { walletId: 'bkash' },
        }),
      );
      expect(walletUpdate(tx)?.archivedAt).toBeInstanceOf(Date);
    });

    it('refuses while money is left in the wallet', async () => {
      const { tx, service } = setup(bkash(), '650');
      await expect(
        service.update('user', 'bkash', { archived: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(walletUpdate(tx)).toBeUndefined();
    });

    it('never archives the main wallet', async () => {
      const { service } = setup(main());
      await expect(
        service.update('user', 'city', { archived: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('moves the default to the main wallet when the default is archived', async () => {
      const { tx, service } = setup(bkash({ isDefault: true }));
      await service.update('user', 'bkash', { archived: true });

      expect(tx.bookWallet.updateMany).toHaveBeenCalledWith({
        where: { bookId: 'book', isMain: true },
        data: { isDefault: true },
      });
      expect(walletUpdate(tx)).toMatchObject({ isDefault: false });
    });

    it('unarchives', async () => {
      const { tx, service } = setup(bkash({ archivedAt: new Date() }));
      await service.update('user', 'bkash', { archived: false });
      expect(walletUpdate(tx)).toMatchObject({ archivedAt: null });
    });
  });

  describe('opening balance', () => {
    it('corrects the opening row and the book balance', async () => {
      const { tx, balance, service } = setup(bkash());
      await service.update('user', 'bkash', { openingBalance: '250.75' });

      expect(tx.transaction.update).toHaveBeenCalledWith({
        where: { id: 'opening' },
        data: { amount: new Prisma.Decimal('250.75') },
      });
      expect(balance.updateBookBalance).toHaveBeenCalledWith(tx, 'book');
    });

    it('creates the opening row when the wallet started empty', async () => {
      const { tx, balance, service } = setup(
        bkash({ openingTransactionId: null }),
      );
      await service.update('user', 'bkash', { openingBalance: '200' });

      expect(tx.transaction.create).toHaveBeenCalledWith({
        data: {
          bookId: 'book',
          type: 'OPENING_BALANCE',
          amount: new Prisma.Decimal('200'),
          date: STARTS,
          paymentMethodId: 'bkash-method',
          walletId: 'bkash',
        },
        select: { id: true },
      });
      expect(tx.bookWallet.update).toHaveBeenCalledWith({
        where: { id: 'bkash' },
        data: { openingTransactionId: 'new-opening' },
      });
      expect(balance.updateBookBalance).toHaveBeenCalled();
    });

    it('removes the opening row when set to zero', async () => {
      const { tx, service } = setup(bkash());
      await service.update('user', 'bkash', { openingBalance: '0' });

      expect(tx.transaction.delete).toHaveBeenCalledWith({
        where: { id: 'opening' },
      });
    });

    it('does nothing when an empty wallet is set to zero', async () => {
      const { tx, balance, service } = setup(
        bkash({ openingTransactionId: null }),
      );
      await service.update('user', 'bkash', { openingBalance: '0' });

      expect(tx.transaction.create).not.toHaveBeenCalled();
      expect(balance.updateBookBalance).not.toHaveBeenCalled();
    });

    it('is not allowed on the main wallet or an archived one', async () => {
      await expect(
        setup(main()).service.update('user', 'city', { openingBalance: '10' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        setup(bkash({ archivedAt: new Date() })).service.update(
          'user',
          'bkash',
          { openingBalance: '10' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
