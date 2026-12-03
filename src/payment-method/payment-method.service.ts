import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { createWithClientId } from '../common/client-id';
import { CreatePaymentMethodDto } from './dto/create-payment-method.dto';

const IN_USE = 'This payment method is in use and cannot be deleted';

@Injectable()
export class PaymentMethodService {
  constructor(private prisma: PrismaService) {}

  async getPaymentMethodsForUser(userId: string) {
    return this.prisma.paymentMethod.findMany({
      where: {
        OR: [
          { isSystem: true },
          { isDefault: true, userId: null },
          { userId: userId },
        ],
      },
      orderBy: [{ isSystem: 'desc' }, { isDefault: 'desc' }, { name: 'asc' }],
    });
  }

  /** Retrying with the same client `id` returns the existing payment method (see client-id.ts). */
  async createUserPaymentMethod(
    userId: string,
    createPaymentMethodDto: CreatePaymentMethodDto,
  ) {
    return createWithClientId(
      createPaymentMethodDto.id,
      {
        owned: (id) =>
          this.prisma.paymentMethod.findFirst({ where: { id, userId } }),
        exists: async (id) =>
          (await this.prisma.paymentMethod.count({ where: { id } })) > 0,
      },
      () => this.insert(userId, createPaymentMethodDto),
    );
  }

  private async insert(
    userId: string,
    createPaymentMethodDto: CreatePaymentMethodDto,
  ) {
    const existingPaymentMethod = await this.prisma.paymentMethod.findFirst({
      where: {
        name: createPaymentMethodDto.name,
        OR: [
          { isSystem: true },
          { isDefault: true, userId: null },
          { userId: userId },
        ],
      },
    });

    if (existingPaymentMethod) {
      throw new ConflictException(
        'Payment method with this name already exists',
      );
    }

    return this.prisma.paymentMethod.create({
      data: {
        id: createPaymentMethodDto.id,
        name: createPaymentMethodDto.name,
        isDefault: false,
        isSystem: false,
        userId: userId,
      },
    });
  }

  async getUserSpecificPaymentMethods(userId: string) {
    return this.prisma.paymentMethod.findMany({
      where: {
        userId: userId,
        isDefault: false,
        isSystem: false,
      },
      orderBy: { name: 'asc' },
    });
  }

  async getDefaultPaymentMethods() {
    return this.prisma.paymentMethod.findMany({
      where: {
        isDefault: true,
        isSystem: false,
        userId: null,
      },
      orderBy: { name: 'asc' },
    });
  }

  async getSystemPaymentMethods() {
    return this.prisma.paymentMethod.findMany({
      where: {
        isSystem: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  async deleteUserPaymentMethod(userId: string, paymentMethodId: string) {
    const paymentMethod = await this.prisma.paymentMethod.findFirst({
      where: {
        id: paymentMethodId,
        userId: userId,
        isDefault: false,
        isSystem: false,
      },
    });

    if (!paymentMethod) {
      throw new NotFoundException(
        'Payment method not found or cannot be deleted',
      );
    }

    await this.assertUnused(paymentMethodId);

    try {
      return await this.prisma.paymentMethod.delete({
        where: { id: paymentMethodId },
      });
    } catch (error) {
      // Something started using it after the checks above.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new BadRequestException(IN_USE);
      }
      throw error;
    }
  }

  /**
   * Refuses to delete a payment method that anything still points at. Wallets, transfers and
   * emergency entries keep their method (the database refuses the delete), and transactions
   * would lose theirs.
   */
  private async assertUnused(paymentMethodId: string) {
    const [wallets, transfers, transactions, emergencyEntries] =
      await this.prisma.$transaction([
        this.prisma.bookWallet.count({ where: { paymentMethodId } }),
        this.prisma.transfer.count({
          where: {
            OR: [
              { fromPaymentMethodId: paymentMethodId },
              { toPaymentMethodId: paymentMethodId },
            ],
          },
        }),
        this.prisma.transaction.count({ where: { paymentMethodId } }),
        this.prisma.emergencyFund.count({ where: { paymentMethodId } }),
      ]);

    if (wallets > 0) {
      throw new BadRequestException(
        'This payment method is a wallet in one of your books. Delete that wallet first',
      );
    }
    if (transfers > 0) {
      throw new BadRequestException(
        'Cannot delete a payment method that is used by transfers',
      );
    }
    if (transactions > 0) {
      throw new BadRequestException(
        'Cannot delete payment method that is being used in transactions',
      );
    }
    if (emergencyEntries > 0) {
      throw new BadRequestException(
        'Cannot delete a payment method that is used by emergency fund entries',
      );
    }
  }

  async updateUserPaymentMethod(
    userId: string,
    paymentMethodId: string,
    updateData: { name: string },
  ) {
    const paymentMethod = await this.prisma.paymentMethod.findFirst({
      where: {
        id: paymentMethodId,
        userId: userId,
        isDefault: false,
        isSystem: false,
      },
    });

    if (!paymentMethod) {
      throw new NotFoundException(
        'Payment method not found or cannot be updated',
      );
    }

    const existingPaymentMethod = await this.prisma.paymentMethod.findFirst({
      where: {
        name: updateData.name,
        OR: [
          { isSystem: true },
          { isDefault: true, userId: null },
          { userId: userId },
        ],
        NOT: { id: paymentMethodId },
      },
    });

    if (existingPaymentMethod) {
      throw new ConflictException(
        'Payment method with this name already exists',
      );
    }

    return this.prisma.paymentMethod.update({
      where: { id: paymentMethodId },
      data: { name: updateData.name },
    });
  }

  async getPaymentMethodById(userId: string, paymentMethodId: string) {
    const paymentMethod = await this.prisma.paymentMethod.findFirst({
      where: {
        id: paymentMethodId,
        OR: [
          { isSystem: true },
          { isDefault: true, userId: null },
          { userId: userId },
        ],
      },
    });

    if (!paymentMethod) {
      throw new NotFoundException('Payment method not found');
    }

    return paymentMethod;
  }
}
