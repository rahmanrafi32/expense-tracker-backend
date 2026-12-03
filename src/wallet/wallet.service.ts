import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { createWithClientId } from '../common/client-id';
import { PrismaService } from '../database/prisma.service';
import { netOfTypeTotals } from '../utils/transaction-sign';
import { CreateWalletDto } from './dto/create-wallet.dto';
import { UpdateWalletDto } from './dto/update-wallet.dto';
import { WalletQueryDto } from './dto/wallet-query.dto';
import { WalletList, WalletView } from './wallet.types';
import { walletRowsWhere } from './wallet-rows';

const walletSelect = {
  id: true,
  paymentMethodId: true,
  kind: true,
  isMain: true,
  isDefault: true,
  sortOrder: true,
  startsAt: true,
  archivedAt: true,
  openingTransactionId: true,
  name: true,
  openingTransaction: { select: { amount: true } },
} satisfies Prisma.BookWalletSelect;

type WalletRecord = Prisma.BookWalletGetPayload<{
  select: typeof walletSelect;
}>;

@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
  ) {}

  /**
   * Adds a wallet to a book by name (the deprecated `paymentMethodId` adds that method as the
   * wallet, named after it). Names are unique in the book, any case. The book's first wallet becomes its main
   * wallet: it is the account the book already was, so it keeps all history and takes no
   * opening balance. A later wallet starts now, and the money already in it is recorded as one
   * OPENING_BALANCE row. Retrying with the same client `id` returns the wallet already created.
   */
  async create(userId: string, dto: CreateWalletDto): Promise<WalletView> {
    return createWithClientId(
      dto.id,
      {
        owned: (id) => this.findOneOrNull(userId, id),
        exists: async (id) =>
          (await this.prisma.bookWallet.count({ where: { id } })) > 0,
      },
      () => this.insert(userId, dto),
    );
  }

  /** One wallet with its balance, as `GET /wallets` lists it. */
  async findOne(userId: string, id: string): Promise<WalletView> {
    const view = await this.findOneOrNull(userId, id);
    if (!view) throw new NotFoundException(`Wallet ${id} not found`);
    return view;
  }

  private async findOneOrNull(
    userId: string,
    id: string,
  ): Promise<WalletView | null> {
    const wallet = await this.prisma.bookWallet.findFirst({
      where: { id, book: { userId } },
      select: { bookId: true },
    });
    if (!wallet) return null;

    const { wallets } = await this.findAll(userId, {
      bookId: wallet.bookId,
      includeArchived: true,
    });
    return wallets.find((view) => view.id === id) ?? null;
  }

  private async insert(userId: string, dto: CreateWalletDto) {
    const openingBalance = new Prisma.Decimal(dto.openingBalance ?? 0);

    const paymentMethod = dto.paymentMethodId
      ? await this.prisma.paymentMethod.findFirst({
          where: {
            id: dto.paymentMethodId,
            OR: [{ userId }, { userId: null, isDefault: true }],
          },
          select: { id: true, name: true },
        })
      : null;
    if (dto.paymentMethodId && !paymentMethod) {
      throw new NotFoundException(
        `Payment method ${dto.paymentMethodId} not found`,
      );
    }
    const name = dto.name ?? paymentMethod?.name;
    if (!name) throw new BadRequestException('Enter the wallet’s name');

    const walletId = await this.prisma.$transaction(async (tx) => {
      // Locking the book makes "is this the first wallet?" and the duplicate check safe
      // against two wallets being added at once.
      const books = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Book"
        WHERE id = ${dto.bookId} AND "userId" = ${userId}
        FOR UPDATE
      `;
      if (books.length === 0) {
        throw new NotFoundException(`Book ${dto.bookId} not found`);
      }

      const existing = await tx.bookWallet.findMany({
        where: { bookId: dto.bookId },
        select: {
          id: true,
          name: true,
          paymentMethodId: true,
          sortOrder: true,
        },
      });
      const duplicate = existing.find(
        (wallet) =>
          sameName(wallet.name, name) ||
          (paymentMethod !== null &&
            wallet.paymentMethodId === paymentMethod.id),
      );
      // A copy of this create sent at the same time got the lock first: return its wallet.
      if (duplicate && dto.id !== undefined && duplicate.id === dto.id)
        return duplicate.id;
      if (duplicate) {
        throw new ConflictException(alreadyAWallet(duplicate.name));
      }

      const isMain = existing.length === 0;
      if (isMain && !openingBalance.isZero()) {
        throw new BadRequestException(
          "The first wallet is the book's own account: its balance is the book balance, so it takes no opening balance",
        );
      }

      const startsAt = isMain ? null : new Date();
      const isDefault = isMain || dto.isDefault === true;
      if (isDefault && !isMain) {
        await tx.bookWallet.updateMany({
          where: { bookId: dto.bookId, isDefault: true },
          data: { isDefault: false },
        });
      }

      const wallet = await tx.bookWallet.create({
        data: {
          id: dto.id,
          bookId: dto.bookId,
          name,
          paymentMethodId: paymentMethod?.id ?? null,
          kind: dto.kind,
          isMain,
          isDefault,
          sortOrder:
            Math.max(-1, ...existing.map((other) => other.sortOrder)) + 1,
          startsAt,
        },
        select: { id: true },
      });

      if (startsAt && openingBalance.gt(0)) {
        // The opening row names the wallet, so it is created after it.
        const opening = await tx.transaction.create({
          data: {
            bookId: dto.bookId,
            type: TransactionType.OPENING_BALANCE,
            amount: openingBalance,
            date: startsAt,
            paymentMethodId: paymentMethod?.id ?? null,
            walletId: wallet.id,
          },
          select: { id: true },
        });
        await tx.bookWallet.update({
          where: { id: wallet.id },
          data: { openingTransactionId: opening.id },
        });
        await this.balance.updateBookBalance(tx, dto.bookId);
      }
      return wallet.id;
    });

    return this.findOne(userId, walletId);
  }

  /**
   * The book's wallets with their balances. A row belongs to the wallet it names in `walletId`;
   * rows without one belong to the main wallet, so the main balance is the book balance minus
   * the others.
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
          this.typeTotals(walletRowsWhere({ ...wallet, bookId: query.bookId })),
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

  /** Changes a wallet's name, kind, default, order, archived state or opening balance. */
  async update(
    userId: string,
    id: string,
    dto: UpdateWalletDto,
  ): Promise<WalletView> {
    await this.prisma.$transaction(async (tx) => {
      const found = await tx.bookWallet.findFirst({
        where: { id, book: { userId } },
        select: { bookId: true },
      });
      if (!found) throw new NotFoundException(`Wallet ${id} not found`);

      // Serialises wallet changes and balance updates for the book.
      await tx.$queryRaw`SELECT id FROM "Book" WHERE id = ${found.bookId} FOR UPDATE`;
      const wallet = await tx.bookWallet.findUniqueOrThrow({
        where: { id },
        select: {
          id: true,
          bookId: true,
          paymentMethodId: true,
          isMain: true,
          isDefault: true,
          startsAt: true,
          archivedAt: true,
          openingTransactionId: true,
        },
      });
      const archived = dto.archived ?? wallet.archivedAt !== null;

      if (dto.name !== undefined) {
        const name = dto.name;
        const others = await tx.bookWallet.findMany({
          where: { bookId: wallet.bookId, id: { not: id } },
          select: { name: true },
        });
        const taken = others.find((other) => sameName(other.name, name));
        if (taken) throw new ConflictException(alreadyAWallet(taken.name));
      }

      if (dto.openingBalance !== undefined) {
        if (wallet.isMain || !wallet.startsAt) {
          throw new BadRequestException(
            "The main wallet has no opening balance: its balance is the book's own history",
          );
        }
        if (wallet.archivedAt && dto.archived !== false) {
          throw new BadRequestException(
            'Unarchive the wallet before changing its opening balance',
          );
        }
        await this.setOpeningBalance(tx, {
          ...wallet,
          startsAt: wallet.startsAt,
          amount: new Prisma.Decimal(dto.openingBalance),
        });
      }

      if (dto.archived === true && !wallet.archivedAt) {
        if (wallet.isMain) {
          throw new BadRequestException('The main wallet cannot be archived');
        }
        const totals = await tx.transaction.groupBy({
          by: ['type'],
          where: walletRowsWhere(wallet),
          orderBy: { type: 'asc' },
          _sum: { amount: true },
        });
        if (!netOfTypeTotals(totals).isZero()) {
          throw new BadRequestException(
            'Only a wallet with a zero balance can be archived. Transfer its money to another wallet first',
          );
        }
      }

      let isDefault = wallet.isDefault;
      if (dto.isDefault === true) {
        if (archived) {
          throw new BadRequestException(
            'An archived wallet cannot be the default',
          );
        }
        isDefault = true;
      } else if (dto.isDefault === false && wallet.isDefault) {
        if (wallet.isMain) {
          throw new BadRequestException(
            'Make another wallet the default instead',
          );
        }
        isDefault = false;
      }
      // An archived wallet is hidden from forms, so it can't stay the default either.
      if (archived && !wallet.isMain) isDefault = false;

      if (isDefault && !wallet.isDefault) {
        await tx.bookWallet.updateMany({
          where: { bookId: wallet.bookId, isDefault: true },
          data: { isDefault: false },
        });
      } else if (!isDefault && wallet.isDefault) {
        await tx.bookWallet.updateMany({
          where: { bookId: wallet.bookId, isMain: true },
          data: { isDefault: true },
        });
      }

      await tx.bookWallet.update({
        where: { id },
        data: {
          name: dto.name,
          kind: dto.kind,
          isDefault,
          sortOrder: dto.sortOrder,
          archivedAt:
            dto.archived === undefined
              ? undefined
              : dto.archived
                ? (wallet.archivedAt ?? new Date())
                : null,
        },
      });
    });

    return this.findOne(userId, id);
  }

  /**
   * Removes a wallet. A non-main wallet can go only while nothing but its opening balance was
   * recorded in it (otherwise it is archived instead); its opening row goes with it. The main
   * wallet can go only when it is the book's last wallet and the book has no transactions: every
   * book with money in it keeps a main wallet. No other transaction is touched.
   */
  async remove(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const found = await tx.bookWallet.findFirst({
        where: { id, book: { userId } },
        select: { bookId: true },
      });
      if (!found) throw new NotFoundException(`Wallet ${id} not found`);

      await tx.$queryRaw`SELECT id FROM "Book" WHERE id = ${found.bookId} FOR UPDATE`;
      const wallet = await tx.bookWallet.findUniqueOrThrow({
        where: { id },
        select: {
          bookId: true,
          paymentMethodId: true,
          isMain: true,
          isDefault: true,
          startsAt: true,
          openingTransactionId: true,
        },
      });

      if (wallet.isMain) {
        const wallets = await tx.bookWallet.count({
          where: { bookId: wallet.bookId },
        });
        if (wallets > 1) {
          throw new BadRequestException(
            'The main wallet can only be deleted after every other wallet in the book',
          );
        }
        const rows = await tx.transaction.count({
          where: { bookId: wallet.bookId },
        });
        if (rows > 0) {
          throw new BadRequestException(
            'The main wallet holds this book’s transactions, so it can’t be deleted. Rename it instead',
          );
        }
        await tx.bookWallet.delete({ where: { id } });
        return;
      }

      const otherRows = await tx.transaction.count({
        where: {
          ...walletRowsWhere({ ...wallet, id }),
          ...(wallet.openingTransactionId
            ? { id: { not: wallet.openingTransactionId } }
            : {}),
        },
      });
      if (otherRows > 0) {
        throw new BadRequestException(
          'This wallet has transactions. Archive it instead once its balance is zero',
        );
      }

      // The opening row goes first: it names the wallet, which can't be deleted under it.
      if (wallet.openingTransactionId) {
        await tx.transaction.delete({
          where: { id: wallet.openingTransactionId },
        });
      }
      await tx.bookWallet.delete({ where: { id } });
      if (wallet.isDefault) {
        await tx.bookWallet.updateMany({
          where: { bookId: wallet.bookId, isMain: true },
          data: { isDefault: true },
        });
      }
      if (wallet.openingTransactionId) {
        await this.balance.updateBookBalance(tx, wallet.bookId);
      }
    });
  }

  /** Creates, changes or removes a non-main wallet's opening row, then updates the book. */
  private async setOpeningBalance(
    tx: Prisma.TransactionClient,
    wallet: {
      id: string;
      bookId: string;
      paymentMethodId: string | null;
      startsAt: Date;
      openingTransactionId: string | null;
      amount: Prisma.Decimal;
    },
  ) {
    if (wallet.openingTransactionId && wallet.amount.isZero()) {
      await tx.bookWallet.update({
        where: { id: wallet.id },
        data: { openingTransactionId: null },
      });
      await tx.transaction.delete({
        where: { id: wallet.openingTransactionId },
      });
    } else if (wallet.openingTransactionId) {
      await tx.transaction.update({
        where: { id: wallet.openingTransactionId },
        data: { amount: wallet.amount },
      });
    } else if (wallet.amount.gt(0)) {
      const opening = await tx.transaction.create({
        data: {
          bookId: wallet.bookId,
          type: TransactionType.OPENING_BALANCE,
          amount: wallet.amount,
          date: wallet.startsAt,
          paymentMethodId: wallet.paymentMethodId,
          walletId: wallet.id,
        },
        select: { id: true },
      });
      await tx.bookWallet.update({
        where: { id: wallet.id },
        data: { openingTransactionId: opening.id },
      });
    } else {
      return;
    }
    await this.balance.updateBookBalance(tx, wallet.bookId);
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

/** Whether two wallet names are the same, ignoring case and surrounding spaces. */
function sameName(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function alreadyAWallet(name: string) {
  return `${name} is already a wallet in this book`;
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
    name: wallet.name,
    kind: wallet.kind,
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
