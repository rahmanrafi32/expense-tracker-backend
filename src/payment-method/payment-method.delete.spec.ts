import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { PaymentMethodService } from './payment-method.service';

type Uses = {
  wallets?: number;
  transfers?: number;
  transactions?: number;
  emergencyEntries?: number;
};

function setup(uses: Uses = {}) {
  const remove = jest.fn().mockResolvedValue({ id: 'pm' });
  const prisma = {
    paymentMethod: {
      findFirst: jest.fn().mockResolvedValue({ id: 'pm' }),
      delete: remove,
    },
    bookWallet: { count: jest.fn().mockResolvedValue(uses.wallets ?? 0) },
    transfer: { count: jest.fn().mockResolvedValue(uses.transfers ?? 0) },
    transaction: {
      count: jest.fn().mockResolvedValue(uses.transactions ?? 0),
    },
    emergencyFund: {
      count: jest.fn().mockResolvedValue(uses.emergencyEntries ?? 0),
    },
    $transaction: (queries: Promise<number>[]) => Promise.all(queries),
  };
  return {
    service: new PaymentMethodService(prisma as unknown as PrismaService),
    remove,
    transferCount: prisma.transfer.count,
  };
}

describe('PaymentMethodService.deleteUserPaymentMethod', () => {
  it('deletes a method nothing uses', async () => {
    const { service, remove } = setup();
    await service.deleteUserPaymentMethod('user', 'pm');
    expect(remove).toHaveBeenCalledWith({ where: { id: 'pm' } });
  });

  it.each<[string, Uses, RegExp]>([
    ['a wallet', { wallets: 1 }, /wallet in one of your books/],
    ['a transfer', { transfers: 1 }, /used by transfers/],
    ['a transaction', { transactions: 2 }, /used in transactions/],
    ['an emergency entry', { emergencyEntries: 1 }, /emergency fund/],
  ])('refuses while %s uses it', async (_what, uses, message) => {
    const { service, remove } = setup(uses);
    const attempt = service.deleteUserPaymentMethod('user', 'pm');
    await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
    await expect(attempt).rejects.toThrow(message);
    expect(remove).not.toHaveBeenCalled();
  });

  it('counts transfers on either side', async () => {
    const { service, transferCount } = setup();
    await service.deleteUserPaymentMethod('user', 'pm');
    expect(transferCount).toHaveBeenCalledWith({
      where: {
        OR: [{ fromPaymentMethodId: 'pm' }, { toPaymentMethodId: 'pm' }],
      },
    });
  });

  it('turns a reference added after the checks into a 400', async () => {
    const { service, remove } = setup();
    remove.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('fk', {
        code: 'P2003',
        clientVersion: 'test',
      }),
    );
    await expect(
      service.deleteUserPaymentMethod('user', 'pm'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
