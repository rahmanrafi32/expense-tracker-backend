import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BookType, Prisma, TransactionType } from '@prisma/client';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { feesCategoryId } from '../category/fees-category';
import { createWithClientId, nullIfNotFound } from '../common/client-id';
import { PrismaService } from '../database/prisma.service';
import { assertWalletTakesRow } from '../wallet/wallet-guard';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { TransferDetail } from './transfer.types';

type LockedBook = {
  id: string;
  name: string;
  type: BookType;
  currency: string;
};

const detailInclude = {
  fromBook: { select: { name: true } },
  toBook: { select: { name: true } },
  fromPaymentMethod: { select: { name: true } },
  toPaymentMethod: { select: { name: true } },
  fromWallet: { select: { name: true } },
  toWallet: { select: { name: true } },
} satisfies Prisma.TransferInclude;

type TransferWithNames = Prisma.TransferGetPayload<{
  include: typeof detailInclude;
}>;

@Injectable()
export class TransferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
    private readonly allocation: AllocationService,
  ) {}

  /** Retrying with the same client `id` returns the existing transfer (see client-id.ts). */
  async create(
    userId: string,
    dto: CreateTransferDto,
  ): Promise<TransferDetail> {
    return createWithClientId(
      dto.id,
      {
        owned: (id) => nullIfNotFound(this.findOne(userId, id)),
        exists: async (id) =>
          (await this.prisma.transfer.count({ where: { id } })) > 0,
      },
      () => this.insert(userId, dto),
    );
  }

  async findOne(userId: string, id: string): Promise<TransferDetail> {
    const transfer = await this.prisma.transfer.findFirst({
      where: { id, userId },
      include: detailInclude,
    });
    if (!transfer) throw new NotFoundException(`Transfer ${id} not found`);
    return toDetail(transfer);
  }

  /**
   * Deletes a transfer with its legs and fee, undoes the allocation of money it brought into an
   * ESCROW book, gives back the unallocated money its outgoing leg and fee used, and
   * recalculates both books. A side whose book was deleted is already gone and is skipped.
   */
  async remove(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Transfer" WHERE "id" = ${id} AND "userId" = ${userId} FOR UPDATE
      `;
      if (!locked.length)
        throw new NotFoundException(`Transfer ${id} not found`);

      const transfer = await tx.transfer.findUniqueOrThrow({
        where: { id },
        select: {
          fromBookId: true,
          toBookId: true,
          feeTransactionId: true,
          legs: { select: { id: true, type: true } },
        },
      });
      const bookIds = [
        ...new Set(
          [transfer.fromBookId, transfer.toBookId].filter(
            (bookId): bookId is string => bookId !== null,
          ),
        ),
      ].sort();
      if (bookIds.length)
        await tx.$queryRaw`
          SELECT "id" FROM "Book" WHERE "id" IN (${Prisma.join(bookIds)}) ORDER BY "id" FOR UPDATE
        `;

      const incoming = transfer.legs.find(
        (leg) => leg.type === TransactionType.TRANSFER_IN,
      );
      if (incoming) await this.allocation.undoAllocation(tx, incoming.id);
      const spending = [
        ...transfer.legs
          .filter((leg) => leg.type === TransactionType.TRANSFER_OUT)
          .map((leg) => leg.id),
        ...(transfer.feeTransactionId ? [transfer.feeTransactionId] : []),
      ];
      await this.allocation.restoreConsumed(tx, spending);

      if (transfer.feeTransactionId)
        await tx.transaction.delete({
          where: { id: transfer.feeTransactionId },
        });
      // Deleting the transfer deletes its legs.
      await tx.transfer.delete({ where: { id } });

      for (const bookId of bookIds)
        await this.balance.updateBookBalance(tx, bookId);
    });
  }

  private async insert(
    userId: string,
    dto: CreateTransferDto,
  ): Promise<TransferDetail> {
    const amount = new Prisma.Decimal(dto.amount);
    if (amount.lte(0))
      throw new BadRequestException('Amount must be greater than zero');
    const fee = new Prisma.Decimal(dto.fee ?? 0);
    const sameBook = dto.fromBookId === dto.toBookId;
    if (sameBook && dto.fromPaymentMethodId === dto.toPaymentMethodId)
      throw new BadRequestException(
        'Pick two different wallets to transfer between',
      );
    const requestedDate = new Date(dto.date);
    const remark = dto.remark?.trim() || null;

    const id = await this.prisma.$transaction(async (tx) => {
      const { from, to } = await this.lockBooks(tx, userId, dto);
      if (from.currency !== to.currency)
        throw new BadRequestException(
          'Both books must use the same currency to transfer between them',
        );

      const source = await this.activeWallet(
        tx,
        from,
        dto.fromPaymentMethodId,
        requestedDate,
      );
      const target = await this.activeWallet(
        tx,
        to,
        dto.toPaymentMethodId,
        requestedDate,
      );
      // Either side may move the date to its wallet's start; the later one suits both.
      const date = source.date > target.date ? source.date : target.date;
      const fromWallet = source.name;
      const toWallet = target.name;

      const transfer = await tx.transfer.create({
        data: {
          id: dto.id,
          userId,
          fromBookId: from.id,
          fromPaymentMethodId: dto.fromPaymentMethodId,
          fromWalletId: source.id,
          toBookId: to.id,
          toPaymentMethodId: dto.toPaymentMethodId,
          toWalletId: target.id,
          amount,
          fee,
          date,
          remark,
        },
      });

      const leg = (
        type: TransactionType,
        bookId: string,
        paymentMethodId: string,
        walletId: string | null,
      ) =>
        tx.transaction.create({
          data: {
            bookId,
            type,
            amount,
            date,
            remark,
            paymentMethodId,
            walletId,
            transferId: transfer.id,
          },
        });
      const out = await leg(
        TransactionType.TRANSFER_OUT,
        from.id,
        dto.fromPaymentMethodId,
        source.rowWalletId,
      );
      const incoming = await leg(
        TransactionType.TRANSFER_IN,
        to.id,
        dto.toPaymentMethodId,
        target.rowWalletId,
      );

      if (fee.gt(0)) {
        // An ordinary expense from the source wallet, so it counts as spending and uses the
        // source book's unallocated money like any other expense.
        const feeRow = await tx.transaction.create({
          data: {
            bookId: from.id,
            type: TransactionType.EXPENSE,
            amount: fee,
            date,
            remark: `Transfer fee · ${fromWallet} → ${toWallet}`,
            categoryId: await feesCategoryId(tx),
            paymentMethodId: dto.fromPaymentMethodId,
            walletId: source.rowWalletId,
          },
        });
        await tx.transfer.update({
          where: { id: transfer.id },
          data: { feeTransactionId: feeRow.id },
        });
        await this.allocation.consumeUnallocated(tx, from.id, fee, feeRow.id);
      }

      // Money moving inside one book is neither new money to allocate nor spending.
      if (!sameBook) {
        if (from.type === BookType.ESCROW)
          await this.allocation.consumeUnallocated(tx, from.id, amount, out.id);
        await this.balance.updateBookBalance(tx, to.id);
        if (dto.autoAllocate ?? to.type === BookType.ESCROW)
          await this.allocation.allocate(
            tx,
            to.id,
            amount,
            date,
            `Automatic allocation for transfer from ${from.name}`,
            incoming.id,
            { paymentMethodId: dto.toPaymentMethodId },
          );
      }
      await this.balance.updateBookBalance(tx, from.id);
      return transfer.id;
    });

    return this.findOne(userId, id);
  }

  /**
   * Locks both books (one when they are the same) in id order, so two transfers between the same
   * books in opposite directions cannot deadlock.
   */
  private async lockBooks(
    tx: Prisma.TransactionClient,
    userId: string,
    dto: CreateTransferDto,
  ): Promise<{ from: LockedBook; to: LockedBook }> {
    const ids = [...new Set([dto.fromBookId, dto.toBookId])].sort();
    const books = await tx.$queryRaw<LockedBook[]>`
      SELECT "id", "name", "type"::text AS "type", "currency"
      FROM "Book"
      WHERE "id" IN (${Prisma.join(ids)}) AND "userId" = ${userId}
      ORDER BY "id"
      FOR UPDATE
    `;
    const from = books.find((book) => book.id === dto.fromBookId);
    const to = books.find((book) => book.id === dto.toBookId);
    if (!from) throw new NotFoundException(`Book ${dto.fromBookId} not found`);
    if (!to) throw new NotFoundException(`Book ${dto.toBookId} not found`);
    return { from, to };
  }

  /**
   * The wallet's id and name, the date to save and the wallet id its rows get, after checking it is an active wallet of the book
   * that can take a row at `date` (see assertWalletTakesRow). The book's name makes the errors
   * clear when the two sides are in different books.
   */
  private async activeWallet(
    tx: Prisma.TransactionClient,
    book: LockedBook,
    paymentMethodId: string,
    date: Date,
  ): Promise<{
    id: string;
    name: string;
    date: Date;
    rowWalletId: string | null;
  }> {
    const wallet = await tx.bookWallet.findUnique({
      where: { bookId_paymentMethodId: { bookId: book.id, paymentMethodId } },
      select: {
        id: true,
        archivedAt: true,
        name: true,
      },
    });
    if (!wallet)
      throw new BadRequestException(
        `That payment method isn't a wallet in ${book.name}. Add it as a wallet first`,
      );
    const name = wallet.name;
    if (wallet.archivedAt)
      throw new BadRequestException(
        `${name} is archived in ${book.name}. Unarchive it first`,
      );
    const placed = await assertWalletTakesRow(tx, {
      bookId: book.id,
      paymentMethodId,
      date,
    });
    // The transfer names the wallet; its rows leave the main wallet as null, like every row.
    return {
      id: wallet.id,
      name,
      date: placed.date,
      rowWalletId: placed.walletId,
    };
  }
}

function toDetail(transfer: TransferWithNames): TransferDetail {
  return {
    id: transfer.id,
    from: {
      bookId: transfer.fromBookId,
      bookName: transfer.fromBook?.name ?? transfer.deletedFromBookName ?? '',
      paymentMethodId: transfer.fromPaymentMethodId,
      // The wallet's own name; its method's for a side whose book was deleted.
      walletName: transfer.fromWallet?.name ?? transfer.fromPaymentMethod.name,
    },
    to: {
      bookId: transfer.toBookId,
      bookName: transfer.toBook?.name ?? transfer.deletedToBookName ?? '',
      paymentMethodId: transfer.toPaymentMethodId,
      walletName: transfer.toWallet?.name ?? transfer.toPaymentMethod.name,
    },
    amount: transfer.amount.toFixed(2),
    fee: transfer.fee.toFixed(2),
    date: transfer.date,
    remark: transfer.remark,
    createdAt: transfer.createdAt,
  };
}
