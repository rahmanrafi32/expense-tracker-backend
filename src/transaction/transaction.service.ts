import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { createWithClientId, nullIfNotFound } from '../common/client-id';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import { placeRow } from '../wallet/wallet-guard';
import { walletOfRow, walletRowsWhere } from '../wallet/wallet-rows';
import { toTransferLeg } from '../transfer/transfer-leg';
import { loadTransactionLabels } from './transaction-labels';
import { ExportTransactionsQueryDto } from './dto/export-transactions-query.dto';
import { TransactionType } from './enums/transaction-type.enum';
import {
  BookType,
  Prisma,
  Transaction,
  TransactionType as LedgerType,
} from '@prisma/client';
import { BalanceService } from '../balance/balance.service';
import { type TransactionUpdateData } from './types/transaction-update-data.type';
import { AllocationService } from '../allocation/allocation.service';
import dayjs from 'dayjs';
import { MONEY_IN_TYPES, netOfTypeTotals } from '../utils/transaction-sign';
import { assertOwnsBook } from '../book/book-access';

/** The fields of a transfer's fee row that can be edited through `/transactions`. */
const FEE_EDITABLE_FIELDS = new Set<string>(['categoryId', 'remark']);

/**
 * Whether an update leaves this field of a row as it is. The app sends the whole form, so a
 * fee-row edit carries its unchanged amount, date, type and wallet too.
 */
function keepsField(
  row: {
    type: LedgerType;
    amount: Prisma.Decimal;
    date: Date;
    paymentMethodId: string | null;
    walletId: string | null;
    /** The book's main wallet, where a row without a wallet id is. */
    mainWalletId?: string | null;
  },
  field: string,
  value: unknown,
): boolean {
  switch (field) {
    case 'amount':
      return new Prisma.Decimal(value as string).equals(row.amount);
    case 'date':
      return new Date(value as string).getTime() === row.date.getTime();
    case 'type':
      return value === row.type;
    case 'paymentMethodId':
      return value === row.paymentMethodId;
    case 'walletId':
      return value === (row.walletId ?? row.mainWalletId);
    case 'autoAllocate':
      // Only applies to income; a fee row is an expense.
      return true;
    default:
      return false;
  }
}

@Injectable()
export class TransactionService {
  constructor(
    private prisma: PrismaService,
    private balanceService: BalanceService,
    private allocationService: AllocationService,
  ) {}

  /** Retrying with the same client `id` returns the existing transaction (see client-id.ts). */
  async create(userId: string, createTransactionDto: CreateTransactionDto) {
    return createWithClientId(
      createTransactionDto.id,
      {
        owned: (id) => nullIfNotFound(this.findOne(userId, id)),
        exists: async (id) =>
          (await this.prisma.transaction.count({ where: { id } })) > 0,
      },
      () => this.insert(userId, createTransactionDto),
    );
  }

  private async insert(
    userId: string,
    createTransactionDto: CreateTransactionDto,
  ) {
    const book = await this.prisma.book.findFirst({
      where: { id: createTransactionDto.bookId, userId },
      select: { type: true },
    });

    if (!book) {
      throw new NotFoundException(`Book not found`);
    }

    const shouldAutoAllocate =
      createTransactionDto.autoAllocate ?? book.type === BookType.ESCROW;

    const decimalAmount = new Prisma.Decimal(createTransactionDto.amount);

    if (decimalAmount.isNegative()) {
      throw new BadRequestException('Amount cannot be negative');
    }

    if (decimalAmount.isZero()) {
      throw new BadRequestException('Amount must be greater than zero');
    }

    const category = await this.prisma.category.findFirst({
      where: {
        id: createTransactionDto.categoryId,

        OR: [
          {
            userId,
          },
          {
            isDefault: true,
            userId: null,
          },
        ],
      },
    });

    if (!category) {
      throw new BadRequestException('Category not found.');
    }

    const requestedDate = dayjs(createTransactionDto.date).toDate();

    try {
      const newTransaction = await this.prisma.$transaction(
        async (tx: Prisma.TransactionClient) => {
          const { date, walletId, paymentMethodId } = await placeRow(
            tx,
            userId,
            {
              bookId: createTransactionDto.bookId,
              walletId: createTransactionDto.walletId,
              paymentMethodId: createTransactionDto.paymentMethodId,
              date: requestedDate,
            },
          );

          const newTransaction = await tx.transaction.create({
            data: {
              id: createTransactionDto.id,
              bookId: createTransactionDto.bookId,
              type: createTransactionDto.type,
              date,
              amount: createTransactionDto.amount
                ? decimalAmount
                : new Prisma.Decimal(0),
              remark: createTransactionDto.remark?.trim(),
              categoryId: category.id,
              paymentMethodId,
              walletId,
            },
            include: {
              book: {
                select: {
                  name: true,
                  user: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                    },
                  },
                },
              },
              category: {
                select: {
                  id: true,
                  name: true,
                },
              },
              paymentMethod: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          });

          await this.balanceService.updateBookBalance(
            tx,
            createTransactionDto.bookId,
          );

          if (
            createTransactionDto.type === TransactionType.INCOME &&
            shouldAutoAllocate
          ) {
            await this.allocationService.allocate(
              tx,
              createTransactionDto.bookId,
              decimalAmount,
              date,
              `Automatic allocation for income transaction`,
              newTransaction.id,
            );
          } else if (createTransactionDto.type === TransactionType.EXPENSE) {
            await this.allocationService.consumeUnallocated(
              tx,
              createTransactionDto.bookId,
              decimalAmount,
            );
          }

          await this.balanceService.updateBookBalance(
            tx,
            createTransactionDto.bookId,
          );

          return newTransaction;
        },
      );

      return this.withBalanceAfterTransaction(newTransaction);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new BadRequestException('Invalid book ID provided');
      }
      throw error;
    }
  }

  /**
   * Every transaction of a book in one response, newest first, optionally limited to a date
   * range, plus the book's balance just before the range (`openingBalance`) so a statement can
   * show running balances. Used for exports, so it skips pagination and per-row balances and
   * selects only the columns an export needs.
   */
  async findAllForExport(userId: string, query: ExportTransactionsQueryDto) {
    const { bookId } = query;
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;

    if (from && to && from > to) {
      throw new BadRequestException('`from` must not be after `to`');
    }

    await assertOwnsBook(this.prisma, userId, bookId);

    // Each row names its wallet; a row without a wallet id is in the main wallet.
    const wallets = await this.prisma.bookWallet.findMany({
      where: { bookId },
      select: { id: true, isMain: true, name: true },
    });
    const withWallet = <T extends { walletId: string | null }>(rows: T[]) =>
      rows.map((row) => {
        const wallet = walletOfRow(wallets, row);
        return {
          ...row,
          wallet: wallet ? { id: wallet.id, name: wallet.name } : null,
        };
      });

    const list = this.prisma.transaction.findMany({
      where: {
        bookId,
        ...(from || to ? { date: { gte: from, lte: to } } : {}),
      },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        type: true,
        date: true,
        amount: true,
        remark: true,
        loanId: true,
        dpsId: true,
        createdAt: true,
        walletId: true,
        category: { select: { id: true, name: true } },
        paymentMethod: { select: { id: true, name: true } },
      },
    });

    if (!from) {
      // The whole history starts from zero.
      return {
        transactions: withWallet(await list),
        openingBalance: '0.00',
      };
    }

    // Balance just before the period: every earlier transaction, loans included, because the
    // book balance includes loan cash (only income/expense totals exclude it). Repeatable read
    // keeps the rows and the opening balance on the same snapshot.
    const [transactions, earlierTotals] = await this.prisma.$transaction(
      [
        list,
        this.prisma.transaction.groupBy({
          by: ['type'],
          where: { bookId, date: { lt: from } },
          orderBy: { type: 'asc' },
          _sum: { amount: true },
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    // Transfers and wallet opening balances moved the book's cash too.
    const openingBalance = netOfTypeTotals(earlierTotals).toFixed(2);

    return { transactions: withWallet(transactions), openingBalance };
  }

  async findAllByBook(
    userId: string,
    bookId: string,
    cursor?: string,
    limit = 10,
    search?: string,
    type?: string,
    sortBy?: string,
    month?: number,
    year?: number,
    categoryId?: string,
    paymentMethodId?: string,
    walletId?: string,
  ) {
    // Queries that don't need each other's results run together: this endpoint fills the first
    // screen of a book, and every wait on the database adds to it.
    const [, wallets] = await Promise.all([
      assertOwnsBook(this.prisma, userId, bookId),
      this.prisma.bookWallet.findMany({
        where: { bookId },
        select: {
          id: true,
          isMain: true,
          name: true,
        },
      }),
    ]);

    const where: Prisma.TransactionWhereInput = {
      bookId,
    };

    if (type === 'TRANSFER') {
      where.type = {
        in: [LedgerType.TRANSFER_OUT, LedgerType.TRANSFER_IN],
      };
    } else if (type && type !== 'ALL') {
      where.type = type as TransactionType;
    }

    if (walletId) {
      // Exactly the rows behind the wallet's balance, so a wallet's history adds up to it.
      const wallet = wallets.find((item) => item.id === walletId);
      if (!wallet) {
        throw new NotFoundException(`Wallet ${walletId} not found`);
      }
      where.AND = [walletRowsWhere({ ...wallet, bookId })];
    } else {
      // A transfer between two wallets of this book is one row: its outgoing leg, which the app
      // labels "City Bank → bKash". A wallet's own history shows its leg instead.
      // Money from a deleted book has no `fromBookId`; it must be asked for by name, because SQL
      // drops a row whose comparison with NULL is neither true nor false.
      where.AND = [
        {
          OR: [
            { type: { not: LedgerType.TRANSFER_IN } },
            { transfer: { is: { fromBookId: null } } },
            { transfer: { is: { fromBookId: { not: bookId } } } },
          ],
        },
      ];
    }

    if (search) {
      where.OR = [
        { remark: { contains: search, mode: 'insensitive' } },
        { category: { name: { contains: search, mode: 'insensitive' } } },
        { paymentMethod: { name: { contains: search, mode: 'insensitive' } } },
      ];
    }

    if (categoryId) {
      where.categoryId = categoryId;
    }

    if (paymentMethodId) {
      where.paymentMethodId = paymentMethodId;
    }

    if (month && year) {
      const startDate = dayjs()
        .year(year)
        .month(month - 1)
        .date(1)
        .startOf('day')
        .toDate();
      const endDate = dayjs()
        .year(year)
        .month(month)
        .date(1)
        .startOf('day')
        .toDate();
      where.date = {
        gte: startDate,
        lt: endDate,
      };
    } else if (year) {
      const startDate = dayjs().year(year).startOf('year').toDate();
      const endDate = dayjs()
        .year(year + 1)
        .startOf('year')
        .toDate();
      where.date = {
        gte: startDate,
        lt: endDate,
      };
    }

    let orderBy: Prisma.TransactionOrderByWithRelationInput[] = [
      { date: 'desc' },
      { createdAt: 'desc' },
      { id: 'desc' },
    ];
    if (sortBy === 'date_asc') {
      orderBy = [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }];
    } else if (sortBy === 'amount_desc') {
      orderBy = [{ amount: 'desc' }, { id: 'desc' }];
    } else if (sortBy === 'amount_asc') {
      orderBy = [{ amount: 'asc' }, { id: 'asc' }];
    }

    const skip = cursor ? parseInt(cursor, 10) : 0;

    const [transactions, totals] = await Promise.all([
      this.prisma.transaction.findMany({ where, orderBy, take: limit, skip }),
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: { ...where, loanId: null, dpsId: null, premiumPayoutId: null },
        orderBy: { type: 'asc' },
        _sum: { amount: true },
      }),
    ]);
    const ids = transactions.map((transaction) => transaction.id);
    const [labelsById, balanceAfterTransactionById] = await Promise.all([
      loadTransactionLabels(this.prisma, ids),
      this.getBalanceAfterTransactionById(bookId, ids),
    ]);

    const hasNextPage = transactions.length === limit;
    const nextCursor = hasNextPage ? String(skip + limit) : null;

    const totalIncome =
      totals.find((t) => t.type === 'INCOME')?._sum?.amount ?? 0;
    const totalExpense =
      totals.find((t) => t.type === 'EXPENSE')?._sum?.amount ?? 0;

    return {
      data: transactions.flatMap((transaction) => {
        const labels = labelsById.get(transaction.id);
        // Deleted after the page was read.
        if (!labels) return [];
        const { transfer, paidPremium, premiumPayout, ...names } = labels;
        const wallet = walletOfRow(wallets, transaction);
        return {
          ...transaction,
          ...names,
          premium: premiumRole(paidPremium, premiumPayout),
          wallet: wallet ? { id: wallet.id, name: wallet.name } : null,
          transfer: transfer ? toTransferLeg(transfer, transaction.type) : null,
          balanceAfterTransaction: balanceAfterTransactionById.get(
            transaction.id,
          ),
        };
      }),
      nextCursor,
      totalIncome,
      totalExpense,
    };
  }

  async findOne(userId: string, id: string) {
    const transaction = await this.prisma.transaction.findFirst({
      where: { id, book: { userId } },

      include: {
        loan: { select: { id: true, personName: true, direction: true } },
        loanRepayment: { select: { id: true } },
        dps: { select: { id: true, bankName: true } },
        ...PREMIUM_CONTEXT,
        transfer: { select: TRANSFER_PREMIUM },
        transferFeeFor: { select: { id: true } },
        category: {
          select: {
            id: true,
            name: true,
          },
        },

        paymentMethod: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!transaction) {
      throw new NotFoundException(`Transaction with id ${id} not found`);
    }

    const { premiumPayment, premiumPayout, transfer, ...row } = transaction;
    return this.withBalanceAfterTransaction({
      ...row,
      premium: premiumContext(premiumPayment, premiumPayout, transfer),
    });
  }

  async update(
    userId: string,
    id: string,
    updateTransactionDto: UpdateTransactionDto,
  ) {
    const existingTransaction = await this.prisma.transaction.findFirst({
      where: { id, book: { userId } },
      include: {
        book: { select: { userId: true } },
        transferFeeFor: { select: { id: true } },
        premiumPayment: { select: { id: true } },
      },
    });

    if (!existingTransaction) {
      throw new NotFoundException(`Transaction with id ${id} not found`);
    }

    if (existingTransaction.loanId) {
      throw new BadRequestException(
        'Use loan endpoints to correct loan transactions',
      );
    }

    if (existingTransaction.dpsId) {
      throw new BadRequestException(
        'Use DPS endpoints to correct DPS transactions',
      );
    }

    assertNotPremiumRow(existingTransaction);

    // A fee row's form sends its wallet back unchanged; a row without a wallet id is in the
    // main wallet, so compare with that.
    const mainWalletId =
      existingTransaction.transferFeeFor &&
      existingTransaction.walletId === null
        ? ((
            await this.prisma.bookWallet.findFirst({
              where: { bookId: existingTransaction.bookId, isMain: true },
              select: { id: true },
            })
          )?.id ?? null)
        : null;
    this.assertNotTransferOrOpeningBalance(
      { ...existingTransaction, mainWalletId },
      updateTransactionDto,
    );

    if (
      updateTransactionDto.amount !== undefined &&
      new Prisma.Decimal(updateTransactionDto.amount).isNegative()
    ) {
      throw new BadRequestException('Amount cannot be negative');
    }

    const updateData: TransactionUpdateData = {
      type: updateTransactionDto.type,
      remark: updateTransactionDto.remark,
      date: updateTransactionDto.date
        ? dayjs(updateTransactionDto.date).toDate()
        : undefined,
      amount: updateTransactionDto.amount
        ? new Prisma.Decimal(updateTransactionDto.amount)
        : undefined,
    };

    if (updateTransactionDto.categoryId !== undefined) {
      const category = await this.prisma.category.findFirst({
        where: {
          id: updateTransactionDto.categoryId,

          OR: [
            {
              userId,
            },
            {
              isDefault: true,
              userId: null,
            },
          ],
        },
      });

      if (!category) {
        throw new BadRequestException(
          'Invalid category or category is not available',
        );
      }

      updateData.categoryId = category.id;
    }

    // A new wallet (or, from older apps, payment method) or date can move the row into or out
    // of a wallet. A row edited without either stays in its wallet, checked at its new date.
    const request =
      updateTransactionDto.walletId !== undefined
        ? { walletId: updateTransactionDto.walletId }
        : updateTransactionDto.paymentMethodId !== undefined
          ? { paymentMethodId: updateTransactionDto.paymentMethodId }
          : existingTransaction.walletId
            ? { walletId: existingTransaction.walletId }
            : null;
    const moves =
      updateTransactionDto.walletId !== undefined ||
      updateTransactionDto.paymentMethodId !== undefined ||
      updateData.date !== undefined;

    const updatedTransaction = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        if (moves && request) {
          const placed = await placeRow(
            tx,
            userId,
            {
              bookId: existingTransaction.bookId,
              ...request,
              date: updateData.date ?? existingTransaction.date,
            },
            {
              walletId: existingTransaction.walletId,
              paymentMethodId: existingTransaction.paymentMethodId,
              date: existingTransaction.date,
            },
          );
          if (placed.date.getTime() !== existingTransaction.date.getTime())
            updateData.date = placed.date;
          updateData.walletId = placed.walletId;
          // A picked wallet or method sets the row's method (null for a wallet without one);
          // a row that only changes date keeps its own.
          if (
            updateTransactionDto.walletId !== undefined ||
            updateTransactionDto.paymentMethodId !== undefined
          )
            updateData.paymentMethodId = placed.paymentMethodId;
        }

        const updatedTransaction = await tx.transaction.update({
          where: { id },
          data: updateData,
          include: {
            category: {
              select: {
                id: true,
                name: true,
              },
            },
            paymentMethod: {
              select: {
                id: true,
                name: true,
              },
            },
            book: {
              select: {
                name: true,
                user: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                  },
                },
              },
            },
          },
        });
        await this.balanceService.updateBookBalance(
          tx,
          existingTransaction.bookId,
        );

        return updatedTransaction;
      },
    );

    return this.withBalanceAfterTransaction(updatedTransaction);
  }

  async remove(userId: string, id: string): Promise<Transaction> {
    const transaction = await this.findOne(userId, id);
    if (transaction.loanId) {
      throw new BadRequestException(
        'Use loan endpoints to delete loan transactions',
      );
    }
    if (transaction.dpsId) {
      throw new BadRequestException(
        'Use DPS endpoints to delete DPS transactions',
      );
    }
    assertNotPremiumRow(transaction);
    this.assertNotTransferOrOpeningBalance(transaction);
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const deletedTransaction = await tx.transaction.delete({
        where: { id },
      });
      // An emergency withdrawal's expense, or a repayment's income, is that entry's money: the
      // entry goes with it, or the fund would still count money that never moved. (The
      // relation only clears the link, so it is deleted here.)
      if (transaction.emergencyFundId) {
        await tx.emergencyFund.deleteMany({
          where: { id: transaction.emergencyFundId },
        });
      }
      await this.balanceService.updateBookBalance(tx, transaction.bookId);
      return deletedTransaction;
    });
  }

  /**
   * Transfer legs, transfer fees and wallet opening balances belong to a transfer or a wallet,
   * so changing one row alone would break the pair or the wallet's balance. Transfers can't be
   * edited yet: they are deleted and recorded again through the transfer endpoints.
   */
  /**
   * Transfer legs and opening balances are written by their own endpoints. A transfer's fee row
   * is an ordinary expense whose category and remark may be changed here (`changes`, on update);
   * its amount, date, type and wallet come from the transfer, and deleting it means deleting
   * the transfer.
   */
  private assertNotTransferOrOpeningBalance(
    row: {
      type: LedgerType;
      amount: Prisma.Decimal;
      date: Date;
      paymentMethodId: string | null;
      walletId: string | null;
      mainWalletId?: string | null;
      transferId: string | null;
      transferFeeFor: { id: string } | null;
    },
    changes?: UpdateTransactionDto,
  ): void {
    if (row.transferId) {
      throw new BadRequestException(
        'Use transfer endpoints to change transfers',
      );
    }
    if (row.transferFeeFor) {
      const onlyLabels =
        changes !== undefined &&
        Object.entries(changes).every(
          ([field, value]) =>
            value === undefined ||
            FEE_EDITABLE_FIELDS.has(field) ||
            keepsField(row, field, value),
        );
      if (!onlyLabels) {
        throw new BadRequestException(
          changes
            ? "Only a transfer fee's category and remark can be changed. Delete the transfer and record it again to change the rest"
            : 'Delete the transfer to remove its fee',
        );
      }
    }
    if (row.type === LedgerType.OPENING_BALANCE) {
      throw new BadRequestException(
        "Use wallet endpoints to change a wallet's opening balance",
      );
    }
  }

  /**
   * Returns each transaction's net book balance immediately after it posts.
   * The full book ledger is used deliberately: list filters and pagination
   * must not change a transaction's historical balance.
   */
  private async getBalanceAfterTransactionById(
    bookId: string,
    transactionIds: string[],
  ): Promise<Map<string, Prisma.Decimal>> {
    if (transactionIds.length === 0) {
      return new Map();
    }

    const balances = await this.prisma.$queryRaw<
      { id: string; balanceAfterTransaction: Prisma.Decimal }[]
    >(Prisma.sql`
      WITH ledger AS (
        SELECT
          t."id",
          SUM(
            CASE
              -- A transfer between two wallets of this book never changes its balance. The list
              -- shows only its outgoing leg, which must not show the money as gone.
              WHEN tr."fromBookId" = tr."toBookId" THEN 0
              WHEN t."type"::text IN (${Prisma.join(MONEY_IN_TYPES)}) THEN t."amount"
              ELSE -t."amount"
            END
          ) OVER (
            ORDER BY t."date" ASC, t."createdAt" ASC, t."id" ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
          ) AS "balanceAfterTransaction"
        FROM "Transaction" t
        LEFT JOIN "Transfer" tr ON tr."id" = t."transferId"
        WHERE t."bookId" = ${bookId}
      )
      SELECT "id", "balanceAfterTransaction"
      FROM ledger
      WHERE "id" IN (${Prisma.join(transactionIds)})
    `);

    return new Map(
      balances.map(({ id, balanceAfterTransaction }) => [
        id,
        new Prisma.Decimal(balanceAfterTransaction),
      ]),
    );
  }

  private async withBalanceAfterTransaction<
    T extends { id: string; bookId: string },
  >(transaction: T): Promise<T & { balanceAfterTransaction: Prisma.Decimal }> {
    const balanceAfterTransactionById =
      await this.getBalanceAfterTransactionById(transaction.bookId, [
        transaction.id,
      ]);

    return {
      ...transaction,
      balanceAfterTransaction:
        balanceAfterTransactionById.get(transaction.id) ??
        new Prisma.Decimal(0),
    };
  }
}

/**
 * A premium's payments and payout are corrected through the premium endpoints, which also put
 * back the bill's due date and sinking fund (a payment) or the policy's status (a payout).
 */
function assertNotPremiumRow(row: {
  premiumPayoutId: string | null;
  premiumPayment?: { id: string } | null;
  premium?: { role: 'PAYMENT' | 'PAYOUT' } | null;
}): void {
  if (row.premiumPayoutId)
    throw new BadRequestException(
      "This is a premium's payout. Reopen the premium to undo it",
    );
  if (row.premiumPayment || row.premium?.role === 'PAYMENT')
    throw new BadRequestException(
      'This row paid a premium. Reverse the payment from the premium to undo it',
    );
}

/** What a row needs to say it belongs to a premium (see `premiumContext`). */
const PREMIUM_CONTEXT = {
  premiumPayment: { select: { premium: { select: { id: true, name: true } } } },
  premiumPayout: { select: { id: true, name: true } },
} satisfies Prisma.TransactionInclude;

/**
 * Finds the premium a transfer paid (a `TRANSFER` bill's payment is linked to its outgoing leg),
 * so both of its legs say so: the incoming one may be in another book.
 */
const TRANSFER_PREMIUM = {
  legs: {
    where: { premiumPayment: { isNot: null } },
    select: {
      premiumPayment: {
        select: { premium: { select: { id: true, name: true } } },
      },
    },
  },
} satisfies Prisma.TransferSelect;

type PaidPremium = { premium: { id: string; name: string } } | null;

/**
 * The premium a row paid (`PAYMENT`, either leg of a transfer that paid it included) or is the
 * payout of (`PAYOUT`), or null. Apps show it on the row and hide edit and delete, because these
 * rows are corrected from the premium.
 */
function premiumContext(
  premiumPayment: PaidPremium,
  premiumPayout: { id: string; name: string } | null,
  transfer?: { legs: { premiumPayment: PaidPremium }[] } | null,
) {
  const paid =
    premiumPayment ??
    transfer?.legs.find((leg) => leg.premiumPayment)?.premiumPayment;
  return premiumRole(paid?.premium ?? null, premiumPayout);
}

function premiumRole(
  paid: { id: string; name: string } | null,
  payout: { id: string; name: string } | null,
) {
  if (paid) return { ...paid, role: 'PAYMENT' as const };
  if (payout) return { ...payout, role: 'PAYOUT' as const };
  return null;
}
