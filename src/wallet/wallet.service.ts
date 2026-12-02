import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { netOfTypeTotals } from '../utils/transaction-sign';
import { WalletQueryDto } from './dto/wallet-query.dto';
import { WalletList, WalletView } from './wallet.types';

const walletSelect = {
  id: true,
  paymentMethodId: true,
  isMain: true,
  isDefault: true,
  sortOrder: true,
  startsAt: true,
  archivedAt: true,
  openingTransactionId: true,
  paymentMethod: { select: { name: true } },
  openingTransaction: { select: { amount: true } },
} satisfies Prisma.BookWalletSelect;

type WalletRecord = Prisma.BookWalletGetPayload<{
  select: typeof walletSelect;
}>;

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The book's wallets with their balances. A row belongs to a non-main wallet when it uses
   * the wallet's payment method and is dated on or after the wallet started; every other row
   * belongs to the main wallet, so the main balance is the book balance minus the others.
   */
  async findAll(userId: string, query: WalletQueryDto): Promise<WalletList> {
    await this.ensureBookOwnership(userId, query.bookId);

    const wallets = await this.prisma.bookWallet.findMany({
      where: { bookId: query.bookId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: walletSelect,
    });
    const others = wallets.filter((wallet) => !wallet.isMain);

    // One snapshot, so the wallets always add up to the book balance.
    const [bookTotals, ...otherTotals] = await this.prisma.$transaction(
      [
        this.typeTotals({ bookId: query.bookId }),
        ...others.map((wallet) =>
          this.typeTotals({
            bookId: query.bookId,
            paymentMethodId: wallet.paymentMethodId,
            date: { gte: wallet.startsAt ?? undefined },
          }),
        ),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    const bookBalance = netOfTypeTotals(bookTotals);
    const views = new Map<string, WalletView>();
    let othersBalance = new Prisma.Decimal(0);
    others.forEach((wallet, index) => {
      const totals = otherTotals[index];
      const balance = netOfTypeTotals(totals);
      const rows = countRows(totals);
      othersBalance = othersBalance.plus(balance);
      views.set(
        wallet.id,
        toView(wallet, balance, rows > (wallet.openingTransactionId ? 1 : 0)),
      );
    });

    const main = wallets.find((wallet) => wallet.isMain);
    if (main) {
      views.set(
        main.id,
        toView(
          main,
          bookBalance.minus(othersBalance),
          countRows(bookTotals) > 0,
        ),
      );
    }

    return {
      wallets: wallets
        .filter((wallet) => query.includeArchived || !wallet.archivedAt)
        .map((wallet) => views.get(wallet.id))
        .filter((view): view is WalletView => view !== undefined),
      total: bookBalance.toFixed(2),
    };
  }

  private typeTotals(where: Prisma.TransactionWhereInput) {
    return this.prisma.transaction.groupBy({
      by: ['type'],
      where,
      orderBy: { type: 'asc' },
      _sum: { amount: true },
      _count: { _all: true },
    });
  }

  private async ensureBookOwnership(userId: string, bookId: string) {
    const book = await this.prisma.book.findFirst({
      where: { id: bookId, userId },
      select: { id: true },
    });
    if (!book) throw new NotFoundException(`Book ${bookId} not found`);
  }
}

function countRows(totals: readonly { _count?: { _all?: number } }[]) {
  return totals.reduce((count, total) => count + (total._count?._all ?? 0), 0);
}

function toView(
  wallet: WalletRecord,
  balance: Prisma.Decimal,
  hasActivity: boolean,
): WalletView {
  return {
    id: wallet.id,
    paymentMethodId: wallet.paymentMethodId,
    name: wallet.paymentMethod.name,
    balance: balance.toFixed(2),
    isMain: wallet.isMain,
    isDefault: wallet.isDefault,
    sortOrder: wallet.sortOrder,
    startsAt: wallet.startsAt,
    openingBalance: wallet.isMain
      ? null
      : (wallet.openingTransaction?.amount ?? new Prisma.Decimal(0)).toFixed(2),
    archived: wallet.archivedAt !== null,
    hasActivity,
  };
}
