import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { Prisma } from '@prisma/client';
import dayjs from 'dayjs';
import { isMoneyIn } from '../utils/transaction-sign';

@Injectable()
export class BalanceService {
  constructor(private readonly prisma: PrismaService) {}

  async updateBookBalance(
    tx: Prisma.TransactionClient,
    bookId: string,
  ): Promise<void> {
    // Lock before reading the ledger so a concurrent cash movement cannot
    // overwrite the book with a balance calculated before it committed.
    await tx.$queryRaw(
      Prisma.sql`SELECT "id" FROM "Book" WHERE "id" = ${bookId} FOR NO KEY UPDATE`,
    );
    const { balance } = await this.getBookBalanceWithTx(tx, bookId);

    await tx.book.update({
      where: { id: bookId },
      data: {
        bookTotalAmount: balance,
        updatedAt: dayjs().toDate(),
      },
    });
  }

  /**
   * The book's cash position from every row. Transfers and opening balances move cash like
   * income and expenses do, so they count here even though they are never income or spending.
   */
  async getBookBalanceWithTx(
    tx: Prisma.TransactionClient,
    bookId: string,
  ): Promise<{
    balance: Prisma.Decimal;
    totalCashIn: Prisma.Decimal;
    totalCashOut: Prisma.Decimal;
  }> {
    const transactions = await tx.transaction.findMany({
      where: { bookId },
      select: {
        amount: true,
        type: true,
      },
    });

    let totalCashIn = new Prisma.Decimal(0);
    let totalCashOut = new Prisma.Decimal(0);
    for (const transaction of transactions) {
      if (isMoneyIn(transaction.type)) {
        totalCashIn = totalCashIn.plus(transaction.amount);
      } else {
        totalCashOut = totalCashOut.plus(transaction.amount);
      }
    }

    const balance = totalCashIn.minus(totalCashOut);

    return {
      balance,
      totalCashIn,
      totalCashOut,
    };
  }
}
