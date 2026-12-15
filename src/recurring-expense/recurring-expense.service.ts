import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { createWithClientId } from '../common/client-id';
import {
  ExpenseStatus,
  Prisma,
  ReccuringExpenses,
  RecurringKind,
  TransactionType,
} from '@prisma/client';
import { CreateRecurringExpenseDto } from './dto/create-recurring-expense';
import { UpdateRecurringExpenseDto } from './dto/update-recurring-expense';
import dayjs, { Dayjs } from 'dayjs';
import { BalanceService } from '../balance/balance.service';
import { EXPENSE_FREQUENCY_MONTHS } from './constants/expense-frequency.constants';
import { type RecurringExpenseDisplayInput } from './types/recurring-expense-display.type';
import { AllocationService } from '../allocation/allocation.service';
import { getRemainingDuration } from '../utils/date-duration';
import { placeRow } from '../wallet/wallet-guard';
import { localCalendarDay } from '../utils/date';
import { TransferService } from '../transfer/transfer.service';
import { checkTransferTarget } from './recurring-transfer-target';
import { assertOwnsBook } from '../book/book-access';
import {
  premiumForBill,
  recordPremiumPayment,
} from '../premiums/premium-payments';

/** The wallet a recurring transfer goes to, as the list shows it. */
const TRANSFER_TARGET_SELECT = {
  id: true,
  name: true,
  bookId: true,
  book: { select: { name: true } },
} satisfies Prisma.BookWalletSelect;

/** The premium a bill pays, as bill lists show it. */
const PREMIUM_LINK_SELECT = {
  id: true,
  name: true,
  totalPremiums: true,
  openingPaidCount: true,
  graceDays: true,
  _count: { select: { payments: true } },
} satisfies Prisma.PremiumSelect;

type PremiumLink = Prisma.PremiumGetPayload<{
  select: typeof PREMIUM_LINK_SELECT;
}>;

const premiumLink = (premium: PremiumLink | null) =>
  premium
    ? {
        id: premium.id,
        name: premium.name,
        paidCount: premium.openingPaidCount + premium._count.payments,
        totalPremiums: premium.totalPremiums,
        // Days after the due date the insurer still accepts it; overdue only after them.
        graceDays: premium.graceDays,
      }
    : null;

@Injectable()
export class RecurringExpenseService {
  constructor(
    private readonly prisma: PrismaService,
    private balanceService: BalanceService,
    private readonly allocationService: AllocationService,
    private readonly transferService: TransferService,
  ) {}

  /** Retrying with the same client `id` returns the existing expense (see client-id.ts). */
  async create(userId: string, dto: CreateRecurringExpenseDto) {
    return createWithClientId(
      dto.id,
      {
        owned: async (id) => {
          const owned = await this.prisma.reccuringExpenses.findFirst({
            where: { id, book: { userId } },
            select: { id: true },
          });
          return owned ? this.findCreated(owned.id) : null;
        },
        exists: async (id) =>
          (await this.prisma.reccuringExpenses.count({ where: { id } })) > 0,
      },
      () => this.insert(userId, dto),
    );
  }

  private async insert(userId: string, dto: CreateRecurringExpenseDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const created = await this.prisma.$transaction((tx) =>
      this.insertInTx(tx, userId, dto),
    );
    return this.findCreated(created);
  }

  /**
   * Creates a bill, and the sinking fund a bill that isn't monthly is saved up for, inside the
   * caller's database transaction; returns its id. Used by `create` and when a premium makes
   * the bill that pays it. The caller checks the user owns the book.
   */
  async insertInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    dto: CreateRecurringExpenseDto,
  ): Promise<string> {
    const decimalAmount = new Prisma.Decimal(dto.amount);

    if (decimalAmount.isNegative()) {
      throw new BadRequestException('Amount cannot be negative');
    }

    if (decimalAmount.isZero()) {
      throw new BadRequestException('Amount must be greater than zero');
    }

    const isTransfer = dto.kind === RecurringKind.TRANSFER;
    const targetWalletId = dto.transferToWalletId;
    if (isTransfer && !targetWalletId)
      throw new BadRequestException('Pick the wallet the money goes to');
    // A transfer is neither income nor spending, so it has no category.
    const category = isTransfer
      ? null
      : await this.findCategoryOrThrow(userId, dto.categoryId, tx);

    // The bill is paid from now on, so its wallet must be one it can take a row now.
    const wallet = await placeRow(tx, userId, {
      bookId: dto.bookId,
      walletId: dto.walletId,
      paymentMethodId: dto.paymentMethodId,
      date: new Date(),
    });
    const target =
      isTransfer && targetWalletId
        ? await checkTransferTarget(
            tx,
            userId,
            { bookId: dto.bookId, walletId: wallet.walletId },
            targetWalletId,
          )
        : null;
    const recurringExpense = await tx.reccuringExpenses.create({
      data: {
        id: dto.id,
        bookId: dto.bookId,
        name: dto.name,
        amount: decimalAmount,
        kind: isTransfer ? RecurringKind.TRANSFER : RecurringKind.EXPENSE,
        transferToWalletId: target?.walletId ?? null,
        categoryId: category?.id ?? null,
        paymentMethodId: wallet.paymentMethodId,
        walletId: wallet.walletId,
        frequency: dto.frequency,
        nextDueDate: dto.nextDueDate,
        status: ExpenseStatus.UNPAID,
      },
    });

    // A bill that isn't monthly is saved up for in a sinking fund. A transfer is the
    // saving itself, so it never gets one.
    if (category && dto.frequency !== 'MONTHLY') {
      await tx.sinkingFund.create({
        data: {
          bookId: dto.bookId,
          name: dto.name,
          targetAmount: decimalAmount,
          savedAmount: new Prisma.Decimal(0),
          cycleStartedAt: dayjs().toDate(),
          deadline: dto.nextDueDate,
          categoryId: category.id,
          recurringExpenseId: recurringExpense.id,
        },
      });
    }
    return recurringExpense.id;
  }

  /** The user's own category or a built-in one; a bill must have one. */
  private async findCategoryOrThrow(
    userId: string,
    categoryId: string | undefined,
    db: Pick<Prisma.TransactionClient, 'category'> = this.prisma,
  ) {
    const category = categoryId
      ? await db.category.findFirst({
          where: {
            id: categoryId,
            OR: [{ userId }, { isDefault: true, userId: null }],
          },
        })
      : null;
    if (!category) throw new BadRequestException('Category not found.');
    return category;
  }

  /** The shape returned by `create`. */
  private async findCreated(id: string) {
    const recurringExpense =
      await this.prisma.reccuringExpenses.findUniqueOrThrow({
        where: { id },
        include: {
          category: { select: { id: true, name: true } },
          paymentMethod: { select: { id: true, name: true } },
        },
      });

    return {
      ...recurringExpense,
      category: recurringExpense.category?.name || null,
      paymentMethod: recurringExpense.paymentMethod?.name || null,
    };
  }

  private computeExpenseDisplay(
    bill: RecurringExpenseDisplayInput,
    now: Dayjs,
  ) {
    const dueDate = localCalendarDay(bill.nextDueDate);
    const daysUntilDue = dueDate.diff(now, 'day');
    const duration = getRemainingDuration(now, dueDate);

    let status: ExpenseStatus;

    if (bill.endedAt) {
      // Its premiums are all paid (or the policy paid out): nothing is due any more.
      status = ExpenseStatus.PAID;
    } else if (daysUntilDue < -(bill.premium?.graceDays ?? 0)) {
      // A premium's bill is still in time during the insurer's grace period.
      status = ExpenseStatus.OVERDUE;
    } else if (daysUntilDue < 0) {
      status = ExpenseStatus.UNPAID;
    } else if (daysUntilDue <= 7) {
      status = ExpenseStatus.UNPAID;
    } else {
      status = bill.status;
    }

    const monthlyEquivalent = new Prisma.Decimal(bill.amount)
      .div(EXPENSE_FREQUENCY_MONTHS[bill.frequency])
      .toDecimalPlaces(2);

    const shortfall = bill.sinkingFund
      ? Prisma.Decimal.max(
          new Prisma.Decimal(bill.sinkingFund.targetAmount).minus(
            new Prisma.Decimal(bill.sinkingFund.savedAmount),
          ),
          new Prisma.Decimal(0),
        )
      : new Prisma.Decimal(0);

    return {
      status,
      monthlyEquivalent: monthlyEquivalent.toNumber(),
      daysUntilDue,
      monthsLeft: duration.months,
      daysLeft: duration.days,
      shortfall: shortfall.toFixed(2),
    };
  }

  async findAllByBook(userId: string, bookId: string) {
    await assertOwnsBook(this.prisma, userId, bookId);

    const bills = await this.prisma.reccuringExpenses.findMany({
      where: { bookId },
      orderBy: { nextDueDate: 'asc' },
      include: {
        category: { select: { id: true, name: true } },
        paymentMethod: { select: { id: true, name: true } },
        wallet: { select: { id: true, name: true } },
        transferToWallet: { select: TRANSFER_TARGET_SELECT },
        sinkingFund: {
          select: {
            id: true,
            targetAmount: true,
            savedAmount: true,
            deadline: true,
          },
        },
        premium: { select: PREMIUM_LINK_SELECT },
      },
    });

    const now = localCalendarDay(new Date());

    return bills.map((b) => ({
      id: b.id,
      bookId: b.bookId,
      name: b.name,
      amount: b.amount,
      kind: b.kind,
      frequency: b.frequency,
      nextDueDate: b.nextDueDate,
      // Set once the bill's premium is paid up or paid out; it is then never due again.
      endedAt: b.endedAt,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,

      category: b.category,
      paymentMethod: b.paymentMethod,
      // The wallet it is paid from; null for the book's main wallet.
      walletId: b.walletId,
      wallet: b.wallet,
      // A transfer's target; null for a bill, and for a transfer whose wallet was deleted.
      transferTo: b.transferToWallet
        ? {
            walletId: b.transferToWallet.id,
            walletName: b.transferToWallet.name,
            bookId: b.transferToWallet.bookId,
            bookName: b.transferToWallet.book.name,
          }
        : null,
      sinkingFund: b.sinkingFund,
      // The insurance premium this bill pays, if any.
      premium: premiumLink(b.premium),

      ...this.computeExpenseDisplay(b, now),
    }));
  }

  private async getExpenseOrThrow(userId: string, id: string) {
    const expense = await this.prisma.reccuringExpenses.findFirst({
      where: { id, book: { userId } },
      include: {
        category: { select: { name: true } },
        transferToWallet: { select: { id: true, bookId: true } },
        sinkingFund: {
          select: {
            id: true,
            targetAmount: true,
            savedAmount: true,
            deadline: true,
          },
        },
        premium: { select: PREMIUM_LINK_SELECT },
      },
    });
    if (!expense) throw new NotFoundException(`Bill ${id} not found`);
    return expense;
  }

  async findOne(userId: string, id: string) {
    const expense = await this.getExpenseOrThrow(userId, id);
    const now = localCalendarDay(new Date());

    return {
      ...expense,
      category: expense.category?.name || null,
      premium: premiumLink(expense.premium),
      ...this.computeExpenseDisplay(expense, now),
    };
  }

  async update(userId: string, id: string, dto: UpdateRecurringExpenseDto) {
    const expense = await this.getExpenseOrThrow(userId, id);
    const kind = dto.kind ?? expense.kind;
    const isTransfer = kind === RecurringKind.TRANSFER;

    // A premium's bill pays exactly its premium: what and how often come from the premium.
    if (
      expense.premium &&
      ((dto.amount !== undefined &&
        !new Prisma.Decimal(dto.amount).equals(expense.amount)) ||
        (dto.frequency !== undefined && dto.frequency !== expense.frequency))
    )
      throw new BadRequestException(
        `${expense.name} pays the premium ${expense.premium.name}. Change its amount or frequency from the premium`,
      );

    if (dto.amount !== undefined) {
      const decimalAmount = new Prisma.Decimal(dto.amount);

      if (decimalAmount.isNegative()) {
        throw new BadRequestException('Amount cannot be negative');
      }

      if (decimalAmount.isZero()) {
        throw new BadRequestException('Amount must be greater than zero');
      }

      // A transfer lets its fund go (below), so only a bill keeps this rule.
      if (
        !isTransfer &&
        expense.sinkingFund &&
        decimalAmount.lt(new Prisma.Decimal(expense.sinkingFund.savedAmount))
      ) {
        throw new BadRequestException(
          `Amount cannot be less than the current saved amount of ${new Prisma.Decimal(
            expense.sinkingFund.savedAmount,
          ).toFixed(2)}`,
        );
      }
    }

    const data: Prisma.ReccuringExpensesUncheckedUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.amount !== undefined) data.amount = new Prisma.Decimal(dto.amount);
    if (dto.frequency !== undefined) data.frequency = dto.frequency;
    if (dto.nextDueDate !== undefined)
      data.nextDueDate = dayjs(dto.nextDueDate).toDate();
    if (kind !== expense.kind) data.kind = kind;

    let categoryId = expense.categoryId;

    if (isTransfer) {
      // A transfer is neither income nor spending, so it has no category.
      data.categoryId = null;
      categoryId = null;
    } else if (dto.categoryId !== undefined) {
      const category = await this.findCategoryOrThrow(userId, dto.categoryId);
      data.categoryId = category.id;
      categoryId = category.id;
    } else if (expense.kind === RecurringKind.TRANSFER) {
      // Turning a transfer back into a bill: a bill needs a category.
      throw new BadRequestException('Choose a category for this bill');
    }

    let walletId = expense.walletId;
    if (dto.walletId !== undefined || dto.paymentMethodId !== undefined) {
      const wallet = await placeRow(this.prisma, userId, {
        bookId: expense.bookId,
        ...(dto.walletId !== undefined
          ? { walletId: dto.walletId }
          : { paymentMethodId: dto.paymentMethodId }),
        date: new Date(),
      });
      data.paymentMethodId = wallet.paymentMethodId;
      data.walletId = wallet.walletId;
      walletId = wallet.walletId;
    }

    if (isTransfer) {
      // Checked again whenever either end may have changed, so the two stay different wallets.
      const targetWalletId =
        dto.transferToWalletId ?? expense.transferToWalletId;
      if (!targetWalletId)
        throw new BadRequestException('Pick the wallet the money goes to');
      const target = await checkTransferTarget(
        this.prisma,
        userId,
        { bookId: expense.bookId, walletId },
        targetWalletId,
      );
      data.transferToWalletId = target.walletId;
    } else if (expense.transferToWalletId) {
      data.transferToWalletId = null;
    }

    const updatedId = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const updated = await tx.reccuringExpenses.update({
          where: { id },
          data,
        });

        const updatedFrequency = dto.frequency ?? expense.frequency;
        // Only a bill that isn't monthly is saved up for; a transfer is the saving itself.
        const needsFund = !isTransfer && updatedFrequency !== 'MONTHLY';
        let createdSinkingFund = false;

        if (!needsFund && expense.sinkingFund) {
          await tx.sinkingFund.update({
            where: { id: expense.sinkingFund.id },
            data: { recurringExpenseId: null },
          });
        } else if (needsFund && expense.sinkingFund) {
          const sinkingFundData: Prisma.SinkingFundUncheckedUpdateInput = {};

          if (dto.name !== undefined) {
            sinkingFundData.name = dto.name.trim();
          }

          if (dto.amount !== undefined) {
            sinkingFundData.targetAmount = new Prisma.Decimal(dto.amount);
          }

          if (dto.nextDueDate !== undefined) {
            sinkingFundData.deadline = dayjs(dto.nextDueDate).toDate();
          }

          if (dto.categoryId !== undefined) {
            sinkingFundData.categoryId = categoryId;
          }

          if (Object.keys(sinkingFundData).length > 0) {
            await tx.sinkingFund.update({
              where: { id: expense.sinkingFund.id },
              data: sinkingFundData,
            });
          }
        } else if (needsFund) {
          await tx.sinkingFund.create({
            data: {
              bookId: expense.bookId,
              name: updated.name,
              targetAmount: updated.amount,
              savedAmount: new Prisma.Decimal(0),
              deadline: updated.nextDueDate,
              cycleStartedAt: dayjs().toDate(),
              categoryId: updated.categoryId,
              recurringExpenseId: updated.id,
            },
          });
          createdSinkingFund = true;
        }

        if (!createdSinkingFund) {
          await this.allocationService.reconcileBook(tx, expense.bookId);
        }

        return updated.id;
      },
    );

    const updated = await this.prisma.reccuringExpenses.findUniqueOrThrow({
      where: { id: updatedId },
      include: {
        category: { select: { id: true, name: true } },
        paymentMethod: { select: { id: true, name: true } },
      },
    });

    return {
      ...updated,
      category: updated.category?.name || null,
      paymentMethod: updated.paymentMethod?.name || null,
    };
  }

  async markPaid(userId: string, id: string): Promise<ReccuringExpenses> {
    const expense = await this.getExpenseOrThrow(userId, id);

    if (expense.endedAt)
      throw new BadRequestException(
        expense.premium
          ? `Every premium of ${expense.premium.name} is paid, so ${expense.name} isn't due any more`
          : `${expense.name} has ended and isn't due any more`,
      );

    if (expense.kind === RecurringKind.TRANSFER)
      return this.markTransferPaid(userId, expense);

    if (expense.sinkingFund) {
      const requiredAmount = new Prisma.Decimal(
        expense.sinkingFund.targetAmount,
      );

      const savedAmount = new Prisma.Decimal(expense.sinkingFund.savedAmount);

      const shortfall = requiredAmount.minus(savedAmount);

      if (shortfall.gt(0)) {
        throw new BadRequestException(
          `Cannot mark ${expense.name} as paid. ${shortfall.toFixed(2)} is still required to fully fund this payment.`,
        );
      }
    }

    const nextDueDate = nextDueDateAfter(expense);

    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Serializes payments on the book, so two can't both pay a premium's last premium.
      await assertOwnsBook(tx, userId, expense.bookId, { lock: true });
      const premium = await premiumForBill(tx, id);
      const paymentDate = dayjs();
      // Paid now, so the wallet already existed; this refuses an archived wallet. A bill
      // without a wallet id is paid from the main wallet.
      const { walletId } = await placeRow(tx, userId, {
        bookId: expense.bookId,
        walletId: expense.walletId,
        date: paymentDate.toDate(),
      });
      const updated = await tx.reccuringExpenses.update({
        where: { id },
        data: {
          status: ExpenseStatus.PAID,
          nextDueDate: nextDueDate.toDate(),
        },
      });

      const payment = await tx.transaction.create({
        data: {
          bookId: expense.bookId,
          type: TransactionType.EXPENSE,
          amount: expense.amount,
          remark: expense.name,
          date: paymentDate.toDate(),
          categoryId: expense.categoryId,
          paymentMethodId: expense.paymentMethodId,
          walletId,
          recurringExpenseId: id,
        },
      });

      const sinkingFund = await tx.sinkingFund.findUnique({
        where: {
          recurringExpenseId: id,
        },
      });

      if (sinkingFund) {
        await tx.sinkingFund.update({
          where: {
            id: sinkingFund.id,
          },
          data: {
            savedAmount: new Prisma.Decimal(0),
            deadline: nextDueDate.toDate(),
            cycleStartedAt: paymentDate.toDate(),
          },
        });
      } else {
        // Recorded against the row, so reversing a premium payment can give it back.
        await this.allocationService.consumeUnallocated(
          tx,
          expense.bookId,
          new Prisma.Decimal(expense.amount),
          payment.id,
        );
      }

      if (premium)
        await recordPremiumPayment(tx, premium, {
          transactionId: payment.id,
          amount: payment.amount,
          date: payment.date,
          previousDueDate: expense.nextDueDate,
          previousCycleStartedAt: sinkingFund?.cycleStartedAt ?? null,
          fundReleased: sinkingFund?.savedAmount ?? null,
        });

      await this.balanceService.updateBookBalance(tx, expense.bookId);

      // The last premium ends the bill; return it as saved.
      return premium
        ? tx.reccuringExpenses.findUniqueOrThrow({ where: { id } })
        : updated;
    });
  }

  /**
   * Pays a recurring transfer: records a normal transfer, now, from the payment's wallet to its
   * target (allocated in an ESCROW target, as any transfer is), linked to the payment, and moves
   * the due date on. Nothing is counted as income or spending.
   */
  private async markTransferPaid(
    userId: string,
    payment: {
      id: string;
      bookId: string;
      name: string;
      amount: Prisma.Decimal;
      walletId: string | null;
      frequency: ReccuringExpenses['frequency'];
      nextDueDate: Date;
      transferToWallet: { id: string; bookId: string } | null;
    },
  ): Promise<ReccuringExpenses> {
    const target = payment.transferToWallet;
    if (!target)
      throw new BadRequestException(
        `The wallet ${payment.name} goes to was deleted. Edit it and pick where the money goes`,
      );

    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const transferId = await this.transferService.createInTx(
        tx,
        userId,
        {
          fromBookId: payment.bookId,
          fromWalletId:
            payment.walletId ?? (await this.mainWalletId(tx, payment.bookId)),
          toBookId: target.bookId,
          toWalletId: target.id,
          amount: new Prisma.Decimal(payment.amount).toFixed(2),
          date: new Date().toISOString(),
          remark: payment.name,
        },
        { recurringExpenseId: payment.id },
      );
      // `createInTx` has locked both books, so the premium's count can't change under us.
      const premium = await premiumForBill(tx, payment.id);
      const updated = await tx.reccuringExpenses.update({
        where: { id: payment.id },
        data: {
          status: ExpenseStatus.PAID,
          nextDueDate: nextDueDateAfter(payment).toDate(),
        },
      });
      if (!premium) return updated;

      const outgoing = await tx.transaction.findFirstOrThrow({
        where: { transferId, type: TransactionType.TRANSFER_OUT },
        select: { id: true, amount: true, date: true },
      });
      await recordPremiumPayment(tx, premium, {
        transactionId: outgoing.id,
        amount: outgoing.amount,
        date: outgoing.date,
        previousDueDate: payment.nextDueDate,
      });
      return tx.reccuringExpenses.findUniqueOrThrow({
        where: { id: payment.id },
      });
    });
  }

  /** The book's main wallet, which a payment saved without a wallet id is paid from. */
  private async mainWalletId(
    tx: Prisma.TransactionClient,
    bookId: string,
  ): Promise<string> {
    const main = await tx.bookWallet.findFirst({
      where: { bookId, isMain: true },
      select: { id: true },
    });
    if (!main)
      throw new BadRequestException("Add this book's main wallet first.");
    return main.id;
  }

  /**
   * Keeps a premium's bill in step with the premium, inside the premium's database transaction:
   * the bill pays one premium, so its name and amount (and its sinking fund's name and target)
   * follow the premium's. The target can't drop below what the fund has already saved.
   */
  async syncFromPremiumInTx(
    tx: Prisma.TransactionClient,
    billId: string,
    changes: { name?: string; amount?: Prisma.Decimal },
  ): Promise<void> {
    if (changes.name === undefined && changes.amount === undefined) return;
    const fund = await tx.sinkingFund.findUnique({
      where: { recurringExpenseId: billId },
      select: { id: true, savedAmount: true },
    });
    if (changes.amount && fund && changes.amount.lt(fund.savedAmount))
      throw new BadRequestException(
        `Amount cannot be less than the ${new Prisma.Decimal(
          fund.savedAmount,
        ).toFixed(2)} already saved for it`,
      );
    await tx.reccuringExpenses.update({
      where: { id: billId },
      data: { name: changes.name, amount: changes.amount },
    });
    if (fund)
      await tx.sinkingFund.update({
        where: { id: fund.id },
        data: { name: changes.name, targetAmount: changes.amount },
      });
  }

  async remove(userId: string, id: string): Promise<ReccuringExpenses> {
    await this.getExpenseOrThrow(userId, id);
    return this.prisma.reccuringExpenses.delete({ where: { id } });
  }

  async getSummary(userId: string, bookId: string) {
    const book = await this.prisma.book.findFirst({
      where: { id: bookId, userId },
      select: { bookTotalAmount: true },
    });
    if (!book) throw new NotFoundException(`Book ${bookId} not found`);

    // An ended bill (its premium is paid up) is never due again.
    const bills = await this.prisma.reccuringExpenses.findMany({
      where: { bookId, endedAt: null },
    });
    const now = dayjs();
    const endOfMonth = now.endOf('month');

    const monthlyTotal = bills.reduce(
      (sum, b) =>
        sum.plus(
          new Prisma.Decimal(b.amount)
            .div(EXPENSE_FREQUENCY_MONTHS[b.frequency])
            .toDecimalPlaces(2),
        ),
      new Prisma.Decimal(0),
    );

    const dueThisMonth = bills.filter((b) => {
      return (
        dayjs(b.nextDueDate).isBefore(endOfMonth) ||
        dayjs(b.nextDueDate).isSame(endOfMonth, 'day')
      );
    });

    const dueThisMonthAmount = dueThisMonth.reduce(
      (sum, b) => sum.plus(new Prisma.Decimal(b.amount)),
      new Prisma.Decimal(0),
    );

    const nextDue = bills
      .filter((b) => !dayjs(b.nextDueDate).isBefore(now.startOf('day')))
      .sort(
        (a, b) =>
          dayjs(a.nextDueDate).valueOf() - dayjs(b.nextDueDate).valueOf(),
      )[0];

    const currentBalance = new Prisma.Decimal(book.bookTotalAmount ?? 0);
    const shortfallRaw = dueThisMonthAmount.minus(currentBalance);
    const hasShortfall = shortfallRaw.gt(0);
    const shortfall = hasShortfall ? shortfallRaw : new Prisma.Decimal(0);

    return {
      monthlyTotal: monthlyTotal.toFixed(2),
      dueThisMonthCount: dueThisMonth.length,
      dueThisMonthAmount: dueThisMonthAmount.toFixed(2),
      nextDue: nextDue
        ? {
            name: nextDue.name,
            amount: new Prisma.Decimal(nextDue.amount).toFixed(2),
            nextDueDate: nextDue.nextDueDate,
            daysUntil: dayjs(nextDue.nextDueDate).diff(
              now.startOf('day'),
              'day',
            ),
          }
        : null,
      currentBalance: currentBalance.toFixed(2),
      shortfall: shortfall.toFixed(2),
      hasShortfall,
      upcomingPayments: dueThisMonth.map((b) => ({
        id: b.id,
        name: b.name,
        amount: new Prisma.Decimal(b.amount).toFixed(2),
        nextDueDate: b.nextDueDate,
      })),
    };
  }
}

/** The due date after this one, one period on. */
function nextDueDateAfter(payment: {
  frequency: ReccuringExpenses['frequency'];
  nextDueDate: Date;
}): Dayjs {
  return dayjs(payment.nextDueDate).add(
    EXPENSE_FREQUENCY_MONTHS[payment.frequency],
    'month',
  );
}
