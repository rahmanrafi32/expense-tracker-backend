import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { CreateBookDto } from './dto/create-book.dto';
import { UpdateBookDto } from './dto/update-book.dto';

@Injectable()
export class BookService {
  constructor(
    private prisma: PrismaService,
    private readonly balance: BalanceService,
  ) {}

  async create(userId: string, createBookDto: CreateBookDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException(`User not found`);
    }

    const { mainWallet } = createBookDto;
    const openingBalance = new Prisma.Decimal(mainWallet.openingBalance ?? 0);

    // One transaction: a failure anywhere leaves neither a book nor a wallet.
    return this.prisma.$transaction(async (tx) => {
      const book = await tx.book.create({
        data: {
          name: createBookDto.name,
          userId,
          currency: createBookDto.currency,
          monthlyIncome: createBookDto.monthlyIncome
            ? new Prisma.Decimal(createBookDto.monthlyIncome)
            : new Prisma.Decimal(0),
          type: createBookDto.type,
        },
      });
      const wallet = await tx.bookWallet.create({
        data: {
          bookId: book.id,
          name: mainWallet.name,
          kind: mainWallet.kind,
          isMain: true,
          isDefault: true,
          sortOrder: 0,
        },
        select: { id: true },
      });
      if (openingBalance.isZero()) return book;

      // The money already in the account: a neutral row in the main wallet, never income.
      // A new book has no history, so this is the only way a main wallet gets one.
      const opening = await tx.transaction.create({
        data: {
          bookId: book.id,
          type: TransactionType.OPENING_BALANCE,
          amount: openingBalance,
          date: book.createdAt,
          walletId: wallet.id,
        },
        select: { id: true },
      });
      await tx.bookWallet.update({
        where: { id: wallet.id },
        data: { openingTransactionId: opening.id },
      });
      await this.balance.updateBookBalance(tx, book.id);
      return tx.book.findUniqueOrThrow({ where: { id: book.id } });
    });
  }

  async findAllByUser(userId: string) {
    const books = await this.prisma.book.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    return this.withUnallocated(books);
  }

  async findOne(id: string) {
    const book = await this.prisma.book.findUnique({
      where: { id },
    });
    if (!book) {
      throw new NotFoundException(`Book with id ${id} not found`);
    }
    return book;
  }

  /** A book of the user's; another user's book is reported as not found. */
  async findOwned(id: string, userId: string) {
    const book = await this.prisma.book.findFirst({
      where: { id, userId },
    });
    if (!book) {
      throw new NotFoundException(`Book with id ${id} not found`);
    }
    const [withAmount] = await this.withUnallocated([book]);
    return withAmount;
  }

  /**
   * Adds `unallocatedAmount` to each book: money that arrived and was not set aside for
   * emergency repayment, sinking funds, or goals, and that no expense has used yet. It is the
   * sum of the book's allocation batches' unallocated money.
   */
  private async withUnallocated<T extends { id: string }>(books: T[]) {
    if (books.length === 0) return [];
    const sums = await this.prisma.allocationBatch.groupBy({
      by: ['bookId'],
      where: {
        bookId: { in: books.map((book) => book.id) },
        unallocatedAmount: { gt: 0 },
      },
      _sum: { unallocatedAmount: true },
    });
    const byBook = new Map(
      sums.map((sum) => [sum.bookId, sum._sum.unallocatedAmount]),
    );
    return books.map((book) => ({
      ...book,
      unallocatedAmount: byBook.get(book.id) ?? new Prisma.Decimal(0),
    }));
  }

  async update(
    id: string,
    updateBookDto: UpdateBookDto,
    currentUserId: string,
  ) {
    const book = await this.findOne(id);
    if (book.userId !== currentUserId) {
      throw new UnauthorizedException(
        'You are not authorized to update this book',
      );
    }
    const updateData: Prisma.BookUpdateInput = {};
    if (updateBookDto.name !== undefined) updateData.name = updateBookDto.name;
    if (updateBookDto.currency !== undefined)
      updateData.currency = updateBookDto.currency;
    if (updateBookDto.monthlyIncome !== undefined)
      updateData.monthlyIncome = new Prisma.Decimal(
        updateBookDto.monthlyIncome,
      );
    if (updateBookDto.type !== undefined) updateData.type = updateBookDto.type;

    return this.prisma.book.update({
      where: { id },
      data: updateData,
    });
  }

  async remove(id: string, currentUserId: string) {
    const book = await this.findOne(id);
    if (book.userId !== currentUserId) {
      throw new UnauthorizedException(
        'You are not authorized to delete this book',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      // Waits for transfers into or out of the book that are being saved, so none is missed.
      await tx.$queryRaw`SELECT "id" FROM "Book" WHERE "id" = ${id} FOR UPDATE`;
      await keepNameOnTransfers(tx, id, book.name);
      // Cascades remove the book's transfer legs, fee rows and wallets; its transfers lose this side.
      const deleted = await tx.book.delete({ where: { id } });
      // A transfer inside this book, or whose other book is gone too, has nothing left to show.
      await tx.transfer.deleteMany({
        where: { userId: book.userId, fromBookId: null, toBookId: null },
      });
      return deleted;
    });
  }
}

/**
 * Copies a book's name and its wallets' names onto its transfers before it is deleted, so the
 * other book's leg can still say where the money went or came from, and lets go of those
 * wallets here. (Deleting the book would clear the wallet ids too, but PostgreSQL checks the
 * wallet link of a row changed earlier in the same transaction before clearing it, and fails.)
 */
async function keepNameOnTransfers(
  tx: Prisma.TransactionClient,
  bookId: string,
  name: string,
) {
  await tx.$executeRaw`
    UPDATE "Transfer" AS t
    SET "deletedFromBookName" = ${name},
        "deletedFromWalletName" = COALESCE(
          (SELECT w."name" FROM "BookWallet" AS w WHERE w."id" = t."fromWalletId"),
          t."deletedFromWalletName"
        ),
        "fromWalletId" = NULL
    WHERE t."fromBookId" = ${bookId}
  `;
  await tx.$executeRaw`
    UPDATE "Transfer" AS t
    SET "deletedToBookName" = ${name},
        "deletedToWalletName" = COALESCE(
          (SELECT w."name" FROM "BookWallet" AS w WHERE w."id" = t."toWalletId"),
          t."deletedToWalletName"
        ),
        "toWalletId" = NULL
    WHERE t."toBookId" = ${bookId}
  `;
}
