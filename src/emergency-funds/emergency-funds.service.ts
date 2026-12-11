import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReserveAllocationType, TransactionType } from '@prisma/client';

import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import {
  toTransferDetail,
  transferDetailInclude,
} from '../transfer/transfer-detail';
import { TransferService } from '../transfer/transfer.service';
import { placeRow } from '../wallet/wallet-guard';
import {
  CreateEmergencyFundsDto,
  EmergencyEntryKind,
  EmergencyEntryType,
} from './dto/create-emergency-fund.dto';
import dayjs from 'dayjs';
import { assertOwnsBook } from '../book/book-access';

/**
 * What `serializeEntry` needs. An entry made by a transfer is found through the transfer's legs:
 * a withdrawal is linked to the outgoing leg (`Transaction.emergencyFundId`); a repayment was
 * written by the allocation of the incoming leg. A cash entry's row has no transfer.
 */
const entryInclude = {
  category: {
    select: {
      id: true,
      name: true,
      isIncome: true,
      isSystem: true,
    },
  },
  paymentMethod: {
    select: {
      id: true,
      name: true,
    },
  },
  transaction: {
    select: { transfer: { include: transferDetailInclude } },
  },
  allocations: {
    select: {
      batch: {
        select: {
          sourceTransaction: {
            select: { transfer: { include: transferDetailInclude } },
          },
        },
      },
    },
  },
} satisfies Prisma.EmergencyFundInclude;

type EntryWithLinks = Prisma.EmergencyFundGetPayload<{
  include: typeof entryInclude;
}>;

@Injectable()
export class EmergencyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
    private readonly transfers: TransferService,
  ) {}

  async create(userId: string, dto: CreateEmergencyFundsDto) {
    if (dto.kind === EmergencyEntryKind.TRANSFER)
      return this.createTransfer(userId, dto);

    if (
      dto.transferToWalletId ||
      dto.transferFromWalletId ||
      dto.fee !== undefined
    ) {
      throw new BadRequestException(
        'Only a transfer moves money to or from another wallet. Send kind TRANSFER',
      );
    }
    const categoryId = dto.categoryId;
    if (!categoryId) {
      throw new BadRequestException('Choose a category');
    }

    const entryId = await this.prisma.$transaction(async (tx) => {
      const books = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "Book"
        WHERE id = ${dto.bookId}
          AND "userId" = ${userId}
          FOR UPDATE
      `;

      const book = books[0];

      if (!book) {
        throw new NotFoundException(`Book ${dto.bookId} not found`);
      }

      const category = await tx.category.findFirst({
        where: {
          id: categoryId,
          OR: [
            {
              userId,
            },
            {
              userId: null,
              isSystem: true,
            },
          ],
        },
        select: {
          id: true,
        },
      });

      if (!category) {
        throw new NotFoundException(`Category ${categoryId} not found`);
      }

      const amount = new Prisma.Decimal(dto.amount);

      if (dto.type === EmergencyEntryType.REPAYMENT) {
        await this.assertOwedAtLeast(tx, dto.bookId, amount);
      }

      const placed = await placeRow(tx, userId, {
        bookId: dto.bookId,
        walletId: dto.walletId,
        paymentMethodId: dto.paymentMethodId,
        date: dto.date ? dayjs(dto.date).toDate() : dayjs().toDate(),
      });

      const transactionType =
        dto.type === EmergencyEntryType.WITHDRAWAL
          ? TransactionType.EXPENSE
          : TransactionType.INCOME;

      const entry = await tx.emergencyFund.create({
        data: {
          bookId: dto.bookId,
          categoryId,
          paymentMethodId: placed.paymentMethodId,
          type: dto.type,
          amount,
          remark: dto.remark,
          date: placed.date,
          walletId: placed.walletId,
        },
      });

      await tx.transaction.create({
        data: {
          bookId: dto.bookId,
          type: transactionType,
          amount,
          remark: dto.remark,
          date: placed.date,
          walletId: placed.walletId,
          categoryId,
          paymentMethodId: placed.paymentMethodId,
          emergencyFundId: entry.id,
        },
      });

      await this.balance.updateBookBalance(tx, dto.bookId);

      return entry.id;
    });

    return this.findEntry(entryId);
  }

  /**
   * Records money taken out of the emergency fund into a wallet in another book (cash from the
   * savings bank's ATM into the day-to-day Cash wallet), or put back from one, as an ordinary
   * transfer: never income or spending. A withdrawal is owed as soon as the money moves and is
   * linked to the transfer's outgoing leg. A repayment is the transfer's arrival, which the
   * allocation already turns into a repayment (the debt is paid first); it can't be more than
   * is owed, so all of it repays.
   */
  private async createTransfer(userId: string, dto: CreateEmergencyFundsDto) {
    const withdrawal = dto.type === EmergencyEntryType.WITHDRAWAL;
    if (dto.categoryId) {
      throw new BadRequestException(
        'A transfer has no category: the money gets one where it is spent',
      );
    }
    if (!dto.walletId) {
      throw new BadRequestException(
        withdrawal
          ? 'Pick the wallet the money leaves'
          : 'Pick the wallet the money goes to',
      );
    }
    if (withdrawal ? dto.transferFromWalletId : dto.transferToWalletId) {
      throw new BadRequestException(
        withdrawal
          ? 'A withdrawal goes to a wallet: send transferToWalletId'
          : 'A repayment comes from a wallet: send transferFromWalletId',
      );
    }
    const otherWalletId = withdrawal
      ? dto.transferToWalletId
      : dto.transferFromWalletId;
    if (!otherWalletId) {
      throw new BadRequestException(
        withdrawal
          ? 'Pick the wallet the money went to'
          : 'Pick the wallet the money came from',
      );
    }

    const amount = new Prisma.Decimal(dto.amount);
    const remark = dto.remark.trim();
    if (!remark) {
      throw new BadRequestException('Add a remark for this entry');
    }
    const transfer = {
      amount: dto.amount,
      fee: dto.fee,
      date: dto.date ? dayjs(dto.date).toISOString() : dayjs().toISOString(),
      remark,
    };

    const entryId = await this.prisma.$transaction(async (tx) => {
      const other = await tx.bookWallet.findFirst({
        where: { id: otherWalletId, book: { userId } },
        select: { bookId: true },
      });
      if (!other) {
        throw new NotFoundException(`Wallet ${otherWalletId} not found`);
      }
      if (other.bookId === dto.bookId) {
        throw new BadRequestException(
          withdrawal
            ? "Pick a wallet in another book. Money moved between this book's own wallets stays in it, so nothing is taken out of the emergency fund"
            : "Pick a wallet in another book. Money moved between this book's own wallets is already in it, so nothing is put back",
        );
      }

      if (withdrawal) {
        const transferId = await this.transfers.createInTx(
          tx,
          userId,
          {
            ...transfer,
            fromBookId: dto.bookId,
            fromWalletId: dto.walletId,
            toBookId: other.bookId,
            toWalletId: otherWalletId,
          },
          { emergencyWithdrawal: true },
        );
        const out = await tx.transaction.findFirstOrThrow({
          where: { transferId, type: TransactionType.TRANSFER_OUT },
          select: {
            id: true,
            date: true,
            walletId: true,
            paymentMethodId: true,
          },
        });
        const entry = await tx.emergencyFund.create({
          data: {
            bookId: dto.bookId,
            type: EmergencyEntryType.WITHDRAWAL,
            amount,
            remark,
            // The transfer may have moved to a wallet's start.
            date: out.date,
            walletId: out.walletId,
            paymentMethodId: out.paymentMethodId,
          },
        });
        await tx.transaction.update({
          where: { id: out.id },
          data: { emergencyFundId: entry.id },
        });
        return entry.id;
      }

      // Both books are locked in id order, as the transfer locks them, before reading the debt.
      const books = [...new Set([dto.bookId, other.bookId])].sort();
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Book"
        WHERE "id" IN (${Prisma.join(books)}) AND "userId" = ${userId}
        ORDER BY "id"
        FOR UPDATE
      `;
      if (!locked.some((book) => book.id === dto.bookId)) {
        throw new NotFoundException(`Book ${dto.bookId} not found`);
      }
      await this.assertOwedAtLeast(tx, dto.bookId, amount);

      const transferId = await this.transfers.createInTx(tx, userId, {
        ...transfer,
        fromBookId: other.bookId,
        fromWalletId: otherWalletId,
        toBookId: dto.bookId,
        toWalletId: dto.walletId,
        autoAllocate: true,
      });
      const repayment = await tx.reserveAllocation.findFirst({
        where: {
          type: ReserveAllocationType.EMERGENCY_REPAYMENT,
          batch: {
            sourceTransaction: {
              transferId,
              type: TransactionType.TRANSFER_IN,
            },
          },
        },
        select: { emergencyFundId: true, amount: true },
      });
      if (!repayment?.emergencyFundId || !repayment.amount.equals(amount)) {
        throw new InternalServerErrorException(
          'The repayment was not recorded. Try again',
        );
      }
      await tx.emergencyFund.update({
        where: { id: repayment.emergencyFundId },
        data: { remark },
      });
      return repayment.emergencyFundId;
    });

    return this.findEntry(entryId);
  }

  async findAllByBook(
    userId: string,
    bookId: string,
    cursor?: string,
    limit = 20,
  ) {
    await assertOwnsBook(this.prisma, userId, bookId);

    const safeLimit = Math.min(Math.max(limit, 1), 100);

    const entries = await this.prisma.emergencyFund.findMany({
      where: {
        bookId,
      },
      orderBy: {
        date: 'desc',
      },
      take: safeLimit + 1,

      ...(cursor
        ? {
            cursor: {
              id: cursor,
            },
            skip: 1,
          }
        : {}),

      include: entryInclude,
    });

    const hasNextPage = entries.length > safeLimit;

    const data = hasNextPage ? entries.slice(0, -1) : entries;

    const nextCursor = hasNextPage ? (data[data.length - 1]?.id ?? null) : null;

    return {
      data: data.map((entry) => this.serializeEntry(entry)),
      nextCursor,
    };
  }

  async getSummary(userId: string, bookId: string) {
    await assertOwnsBook(this.prisma, userId, bookId);

    const { totalBorrowed, totalRepaid } = await this.totals(
      this.prisma,
      bookId,
    );

    const netOwed = totalBorrowed.minus(totalRepaid);

    const lastWithdrawal = await this.prisma.emergencyFund.findFirst({
      where: {
        bookId,
        type: EmergencyEntryType.WITHDRAWAL,
      },
      orderBy: {
        date: 'desc',
      },
      include: entryInclude,
    });

    return {
      totalBorrowed: totalBorrowed.toFixed(2),

      totalRepaid: totalRepaid.toFixed(2),

      netOwed: netOwed.toFixed(2),

      lastWithdrawal: lastWithdrawal
        ? this.serializeEntry(lastWithdrawal)
        : null,
    };
  }

  /**
   * Deletes an entry with the money it moved. An entry made by a transfer goes with its whole
   * transfer (both sides and the fee; see `TransferService.removeInTx`), so the wallets and what's
   * owed change back together. A cash entry goes with its income or expense row.
   */
  async remove(userId: string, id: string) {
    const linked = await this.prisma.emergencyFund.findFirst({
      where: { id, book: { userId } },
      include: entryInclude,
    });
    if (!linked) {
      throw new NotFoundException(`Emergency entry ${id} not found`);
    }
    const transferId = entryTransfer(linked)?.id;
    if (transferId) {
      await this.prisma.$transaction(async (tx) => {
        await this.transfers.removeInTx(tx, userId, transferId);
        // Normally gone with the transfer already.
        await tx.emergencyFund.deleteMany({ where: { id } });
      });
      return {
        deleted: true,
      };
    }

    return this.prisma.$transaction(async (tx) => {
      const entries = await tx.$queryRaw<
        {
          id: string;
          bookId: string;
          transactionId: string | null;
        }[]
      >`
        SELECT ef.id,
               ef."bookId",
               t.id AS "transactionId"
        FROM "EmergencyFund" ef
               INNER JOIN "Book" b
                          ON b.id = ef."bookId"
               LEFT JOIN "Transaction" t
                         ON t."emergencyFundId" = ef.id
        WHERE ef.id = ${id}
          AND b."userId" = ${userId}
          FOR UPDATE OF ef, b
      `;

      const entry = entries[0];

      if (!entry) {
        throw new NotFoundException(`Emergency entry ${id} not found`);
      }

      if (entry.transactionId) {
        await tx.transaction.delete({
          where: {
            id: entry.transactionId,
          },
        });
      }

      await tx.emergencyFund.delete({
        where: {
          id,
        },
      });

      await this.balance.updateBookBalance(tx, entry.bookId);

      return {
        deleted: true,
      };
    });
  }

  private async findEntry(id: string) {
    const entry = await this.prisma.emergencyFund.findUniqueOrThrow({
      where: { id },
      include: entryInclude,
    });
    return this.serializeEntry(entry);
  }

  private async totals(client: Prisma.TransactionClient, bookId: string) {
    const totals = await client.emergencyFund.groupBy({
      by: ['type'],
      where: {
        bookId,
      },
      _sum: {
        amount: true,
      },
    });

    return {
      totalBorrowed:
        totals.find((item) => item.type === 'WITHDRAWAL')?._sum.amount ??
        new Prisma.Decimal(0),
      totalRepaid:
        totals.find((item) => item.type === 'REPAYMENT')?._sum.amount ??
        new Prisma.Decimal(0),
    };
  }

  /** Refuses a repayment of more than is owed. Call with the book locked. */
  private async assertOwedAtLeast(
    tx: Prisma.TransactionClient,
    bookId: string,
    amount: Prisma.Decimal,
  ) {
    const { totalBorrowed, totalRepaid } = await this.totals(tx, bookId);
    const netOwed = totalBorrowed.minus(totalRepaid);

    if (amount.gt(netOwed)) {
      throw new BadRequestException(
        `Repayment of ${amount.toFixed(
          2,
        )} exceeds outstanding amount of ${netOwed.toFixed(2)}`,
      );
    }
  }

  private serializeEntry(entry: EntryWithLinks) {
    const transfer = entryTransfer(entry);
    return {
      id: entry.id,
      bookId: entry.bookId,
      type: entry.type,
      kind: transfer ? EmergencyEntryKind.TRANSFER : EmergencyEntryKind.CASH,
      amount: entry.amount.toFixed(2),
      remark: entry.remark,
      date: entry.date,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      // Null for a transfer.
      category: entry.category,
      paymentMethod: entry.paymentMethod,
      // Null for the book's main wallet.
      walletId: entry.walletId,
      // The transfer that moved the money, for a TRANSFER entry.
      transfer: transfer ? toTransferDetail(transfer) : null,
    };
  }
}

/** The transfer that made an entry, or null for a cash entry. */
function entryTransfer(entry: EntryWithLinks) {
  return (
    entry.transaction?.transfer ??
    entry.allocations
      .map((allocation) => allocation.batch.sourceTransaction?.transfer)
      .find((transfer) => !!transfer) ??
    null
  );
}
