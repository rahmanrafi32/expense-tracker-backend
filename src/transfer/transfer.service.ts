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
import { placeRow } from '../wallet/wallet-guard';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { toTransferDetail, transferDetailInclude } from './transfer-detail';
import { TransferDetail } from './transfer.types';

type LockedBook = {
  id: string;
  name: string;
  type: BookType;
  currency: string;
};

/** Links `createInTx` adds to the transfer it records. */
type TransferLinks = {
  /** The recurring payment the outgoing leg pays. */
  recurringExpenseId?: string;
  /**
   * The transfer takes money out of a savings book's emergency fund. It is borrowed (the entry
   * the caller links to the outgoing leg says how much is owed back), so like a cash withdrawal
   * it doesn't use the book's unallocated money. A fee still does.
   */
  emergencyWithdrawal?: boolean;
};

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
      include: transferDetailInclude,
    });
    if (!transfer) throw new NotFoundException(`Transfer ${id} not found`);
    return toTransferDetail(transfer);
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // A transfer that paid a premium is undone from the premium, which also puts the bill's
      // due date back. (The premium's reversal calls `removeInTx` itself.)
      const paidPremium = await tx.premiumPayment.count({
        where: { transaction: { transferId: id, transfer: { userId } } },
      });
      if (paidPremium)
        throw new BadRequestException(
          'This transfer paid a premium. Reverse the payment from the premium to undo it',
        );
      await this.removeInTx(tx, userId, id);
    });
  }

  /**
   * Deletes a transfer with its legs and fee, inside the caller's database transaction: undoes
   * the allocation of money it brought into an ESCROW book (an emergency repayment it made
   * included), deletes the emergency withdrawal linked to its outgoing leg, gives back the
   * unallocated money its outgoing leg and fee used, and recalculates both books. A side whose
   * book was deleted is already gone and is skipped.
   */
  async removeInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    id: string,
  ): Promise<void> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Transfer" WHERE "id" = ${id} AND "userId" = ${userId} FOR UPDATE
      `;
    if (!locked.length) throw new NotFoundException(`Transfer ${id} not found`);

    const transfer = await tx.transfer.findUniqueOrThrow({
      where: { id },
      select: {
        fromBookId: true,
        toBookId: true,
        feeTransactionId: true,
        legs: { select: { id: true, type: true, emergencyFundId: true } },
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
    // An emergency withdrawal made by this transfer goes with it, so what's owed drops back.
    const withdrawals = transfer.legs
      .map((leg) => leg.emergencyFundId)
      .filter((entryId): entryId is string => !!entryId);
    if (withdrawals.length)
      await tx.emergencyFund.deleteMany({
        where: { id: { in: withdrawals } },
      });

    for (const bookId of bookIds)
      await this.balance.updateBookBalance(tx, bookId);
  }

  private async insert(
    userId: string,
    dto: CreateTransferDto,
  ): Promise<TransferDetail> {
    // Checked before a database transaction is opened.
    parseRequest(dto);
    const id = await this.prisma.$transaction((tx) =>
      this.createInTx(tx, userId, dto),
    );
    return this.findOne(userId, id);
  }

  /**
   * Records a transfer inside the caller's database transaction and returns its id: both legs,
   * the fee, the allocation of money arriving in an ESCROW book, and both books' balances. Used
   * by `create`, by marking a recurring transfer paid and by emergency transfers, so all follow
   * the same rules (see `TransferLinks`).
   */
  async createInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    dto: CreateTransferDto,
    links: TransferLinks = {},
  ): Promise<string> {
    const { amount, fee, sameBook, fromSide, toSide, requestedDate, remark } =
      parseRequest(dto);

    const { from, to } = await this.lockBooks(tx, userId, dto);
    if (from.currency !== to.currency)
      throw new BadRequestException(
        'Both books must use the same currency to transfer between them',
      );

    const source = await this.activeWallet(
      tx,
      userId,
      from,
      fromSide,
      requestedDate,
    );
    const target = await this.activeWallet(
      tx,
      userId,
      to,
      toSide,
      requestedDate,
    );
    if (source.id === target.id)
      throw new BadRequestException(
        'Pick two different wallets to transfer between',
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
        fromPaymentMethodId: source.paymentMethodId,
        fromWalletId: source.id,
        toBookId: to.id,
        toPaymentMethodId: target.paymentMethodId,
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
      paymentMethodId: string | null,
      walletId: string | null,
      recurringExpenseId?: string,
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
          recurringExpenseId,
        },
      });
    const out = await leg(
      TransactionType.TRANSFER_OUT,
      from.id,
      source.paymentMethodId,
      source.rowWalletId,
      links.recurringExpenseId,
    );
    const incoming = await leg(
      TransactionType.TRANSFER_IN,
      to.id,
      target.paymentMethodId,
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
          paymentMethodId: source.paymentMethodId,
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
      if (from.type === BookType.ESCROW && !links.emergencyWithdrawal)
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
          {
            walletId: target.rowWalletId,
            paymentMethodId: target.paymentMethodId,
          },
        );
    }
    await this.balance.updateBookBalance(tx, from.id);
    return transfer.id;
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
   * The side's wallet, picked by id (or, from older apps, by payment method), after checking it
   * is an active wallet of the book that can take a row at `date` (see `placeRow`). Returns the
   * wallet, the date to save and the wallet id its rows get (null for the main wallet, like
   * every main-wallet row). The book's name makes the errors clear when the two sides are in
   * different books.
   */
  private async activeWallet(
    tx: Prisma.TransactionClient,
    userId: string,
    book: LockedBook,
    side: { walletId?: string; paymentMethodId?: string },
    date: Date,
  ): Promise<{
    id: string;
    name: string;
    paymentMethodId: string | null;
    date: Date;
    rowWalletId: string | null;
  }> {
    const wallet = await tx.bookWallet.findFirst({
      where: side.walletId
        ? { id: side.walletId, bookId: book.id }
        : { bookId: book.id, paymentMethodId: side.paymentMethodId },
      select: {
        id: true,
        archivedAt: true,
        name: true,
        paymentMethodId: true,
      },
    });
    if (!wallet)
      throw new BadRequestException(
        side.walletId
          ? `That wallet isn't in ${book.name}. Pick one of its wallets`
          : `That payment method isn't a wallet in ${book.name}. Add it as a wallet first`,
      );
    const name = wallet.name;
    if (wallet.archivedAt)
      throw new BadRequestException(
        `${name} is archived in ${book.name}. Unarchive it first`,
      );
    const placed = await placeRow(tx, userId, {
      bookId: book.id,
      walletId: wallet.id,
      date,
    });
    return {
      id: wallet.id,
      name,
      paymentMethodId: wallet.paymentMethodId,
      date: placed.date,
      rowWalletId: placed.walletId,
    };
  }
}

/** The request's amounts and sides, refusing a request that can't be a transfer. */
function parseRequest(dto: CreateTransferDto) {
  const amount = new Prisma.Decimal(dto.amount);
  if (amount.lte(0))
    throw new BadRequestException('Amount must be greater than zero');
  const fromSide = {
    walletId: dto.fromWalletId,
    paymentMethodId: dto.fromPaymentMethodId,
  };
  const toSide = {
    walletId: dto.toWalletId,
    paymentMethodId: dto.toPaymentMethodId,
  };
  if (!fromSide.walletId && !fromSide.paymentMethodId)
    throw new BadRequestException('Pick the wallet the money leaves');
  if (!toSide.walletId && !toSide.paymentMethodId)
    throw new BadRequestException('Pick the wallet the money goes to');
  return {
    amount,
    fee: new Prisma.Decimal(dto.fee ?? 0),
    sameBook: dto.fromBookId === dto.toBookId,
    fromSide,
    toSide,
    requestedDate: new Date(dto.date),
    remark: dto.remark?.trim() || null,
  };
}
