import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ExpenseFrequency,
  ExpenseStatus,
  PremiumPaymentSource,
  PremiumStatus,
  Prisma,
  RecurringKind,
  TransactionType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { BalanceService } from '../balance/balance.service';
import { AllocationService } from '../allocation/allocation.service';
import { TransferService } from '../transfer/transfer.service';
import { RecurringExpenseService } from '../recurring-expense/recurring-expense.service';
import { assertOwnsBook } from '../book/book-access';
import { createWithClientId, nullIfNotFound } from '../common/client-id';
import { postedAtFor } from '../common/posted-at';
import { placeRow } from '../wallet/wallet-guard';
import { dateOnly, postingTime } from '../dps/dps-progress';
import {
  ClosePremiumDto,
  CreatePremiumDto,
  PayPremiumDto,
  PremiumQueryDto,
  UpdatePremiumDto,
} from './dto/premium.dto';
import {
  defaultGraceDays,
  paymentOrder,
  premiumDueDate,
  premiumProgress,
  premiumToday,
  serializePremium,
} from './premium-progress';
import { payablePremium, recordPremiumPayment } from './premium-payments';

/** The bill a premium is paid by, as premiums show it. */
const BILL_SELECT = {
  id: true,
  name: true,
  kind: true,
  nextDueDate: true,
  walletId: true,
  endedAt: true,
  sinkingFund: { select: { id: true, targetAmount: true, savedAmount: true } },
} satisfies Prisma.ReccuringExpensesSelect;

const PREMIUM_INCLUDE = {
  payments: true,
  recurringExpense: { select: BILL_SELECT },
} satisfies Prisma.PremiumInclude;

type LoadedPremium = Prisma.PremiumGetPayload<{
  include: typeof PREMIUM_INCLUDE;
}>;

const decimalOrNull = (value: string | null | undefined) =>
  value === undefined
    ? undefined
    : value === null
      ? null
      : new Prisma.Decimal(value);

/** An optional text field: undefined keeps it, an empty or null value clears it. */
const textOrNull = (value: string | null | undefined) =>
  value === undefined ? undefined : value || null;

/** Premiums paid so far in the app: how many and their total. */
type InApp = { count: number; total: Prisma.Decimal };

const sumOf = (payments: readonly { amount: Prisma.Decimal }[]): InApp => ({
  count: payments.length,
  total: payments.reduce(
    (sum, payment) => sum.plus(payment.amount),
    new Prisma.Decimal(0),
  ),
});

@Injectable()
export class PremiumsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
    private readonly allocation: AllocationService,
    private readonly transfers: TransferService,
    private readonly bills: RecurringExpenseService,
  ) {}

  private date(value: string) {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value
    )
      throw new BadRequestException('Invalid calendar date');
    return date;
  }

  /**
   * A payment's calendar date and the moment its cash row is posted: from the device's
   * `postedAt` when it sends one, otherwise (older apps) from the app time zone, as for DPS.
   */
  private payment(dto: { date: string; postedAt?: string }) {
    const date = this.date(dto.date);
    if (dto.postedAt !== undefined)
      return { date, postedAt: postedAtFor(dto.date, dto.postedAt) };
    if (dto.date > premiumToday())
      throw new BadRequestException('Actual payments cannot be future dated');
    return { date, postedAt: postingTime(dto.date) };
  }

  private positive(value: string, field = 'Amount') {
    const amount = new Prisma.Decimal(value);
    if (amount.lte(0))
      throw new BadRequestException(`${field} must be greater than zero`);
    return amount;
  }

  /** The transaction keeps its premium context; the user's note is added to it. */
  private remark(base: string, notes?: string) {
    const note = notes?.trim();
    return note ? `${base} · ${note}` : base;
  }

  private checkMaturity(
    firstDueDate: Date,
    maturityDate: Date | null | undefined,
    maturityAmount: Prisma.Decimal | null | undefined,
  ) {
    if (maturityDate && maturityDate < firstDueDate)
      throw new BadRequestException(
        'The maturity date cannot be before the first premium',
      );
    if (maturityAmount && maturityAmount.lte(0))
      throw new BadRequestException(
        'Maturity amount must be greater than zero',
      );
  }

  /** The user's own category or a built-in one. */
  private async category(
    tx: Prisma.TransactionClient,
    userId: string,
    categoryId: string,
  ) {
    const category = await tx.category.findFirst({
      where: {
        id: categoryId,
        OR: [{ userId }, { isDefault: true, userId: null }],
      },
      select: { id: true },
    });
    if (!category) throw new BadRequestException('Category not found.');
    return category.id;
  }

  /** Loads a premium the user owns; with `lock`, takes the book lock first and re-reads it. */
  private async premium(
    tx: Prisma.TransactionClient,
    userId: string,
    id: string,
    lock = false,
  ): Promise<LoadedPremium> {
    const found = await tx.premium.findFirst({
      where: { id, book: { userId } },
      select: { bookId: true },
    });
    if (!found) throw new NotFoundException('Premium not found');
    await assertOwnsBook(tx, userId, found.bookId, { lock });
    const premium = await tx.premium.findFirst({
      where: { id, book: { userId } },
      include: PREMIUM_INCLUDE,
    });
    if (!premium) throw new NotFoundException('Premium not found');
    return premium;
  }

  private present(
    { recurringExpense, ...premium }: LoadedPremium,
    withPayments = true,
  ) {
    return serializePremium(premium, { withPayments, bill: recurringExpense });
  }

  /**
   * The opening figures (premiums paid before the app) from what the user says is paid in all:
   * `paidSoFarCount` / `paidSoFarAmount` less what the app already holds. Undefined when the
   * request doesn't say.
   */
  private opening(
    dto: { paidSoFarCount?: number; paidSoFarAmount?: string },
    amount: Prisma.Decimal,
    inApp: InApp,
  ) {
    if (dto.paidSoFarCount === undefined) {
      if (dto.paidSoFarAmount !== undefined)
        throw new BadRequestException(
          'Send paidSoFarCount with paidSoFarAmount',
        );
      return undefined;
    }
    const openingPaidCount = dto.paidSoFarCount - inApp.count;
    if (openingPaidCount < 0)
      throw new BadRequestException(
        `${inApp.count} premiums are already recorded, more than the ${dto.paidSoFarCount} paid so far`,
      );
    const openingPaidAmount =
      dto.paidSoFarAmount !== undefined
        ? new Prisma.Decimal(dto.paidSoFarAmount).minus(inApp.total)
        : amount.times(openingPaidCount);
    if (openingPaidAmount.isNegative())
      throw new BadRequestException(
        `${inApp.total.toFixed(2)} is already recorded, more than the ${dto.paidSoFarAmount} paid so far`,
      );
    return { openingPaidCount, openingPaidAmount };
  }

  /**
   * Links an existing bill to a premium and imports the payments it already posted (its EXPENSE
   * rows, or its transfers' outgoing legs) that no premium holds yet. Its sinking fund, and what
   * the fund has saved, carry on unchanged.
   */
  private async attach(
    tx: Prisma.TransactionClient,
    userId: string,
    premium: {
      id: string;
      bookId: string;
      amount: Prisma.Decimal;
      frequency: ExpenseFrequency;
    },
    billId: string,
  ): Promise<InApp> {
    const bill = await tx.reccuringExpenses.findFirst({
      where: { id: billId, book: { userId } },
      select: {
        id: true,
        bookId: true,
        name: true,
        amount: true,
        frequency: true,
        premium: { select: { id: true } },
      },
    });
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.bookId !== premium.bookId)
      throw new BadRequestException("Pick one of this book's bills");
    if (bill.premium && bill.premium.id !== premium.id)
      throw new BadRequestException(`${bill.name} already pays a premium`);
    if (
      !new Prisma.Decimal(bill.amount).equals(premium.amount) ||
      bill.frequency !== premium.frequency
    )
      throw new BadRequestException(
        `${bill.name} is ${new Prisma.Decimal(bill.amount).toFixed(2)} ${bill.frequency}. The premium's amount and frequency must match it`,
      );

    const rows = await tx.transaction.findMany({
      where: {
        recurringExpenseId: bill.id,
        type: { in: [TransactionType.EXPENSE, TransactionType.TRANSFER_OUT] },
        premiumPayment: { is: null },
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, amount: true, date: true },
    });
    if (rows.length)
      await tx.premiumPayment.createMany({
        data: rows.map((row) => ({
          premiumId: premium.id,
          amount: row.amount,
          date: row.date,
          source: PremiumPaymentSource.IMPORTED,
          transactionId: row.id,
        })),
      });
    await tx.premium.update({
      where: { id: premium.id },
      data: { recurringExpenseId: bill.id },
    });
    return sumOf(rows);
  }

  /**
   * Keeps the linked bill's `endedAt` in step with the premium: a bill stops being due once the
   * policy is paid up or has paid out, and is due again if a reversal or reopening undoes that.
   */
  private async syncBillEnd(tx: Prisma.TransactionClient, id: string) {
    const premium = await tx.premium.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        totalPremiums: true,
        openingPaidCount: true,
        recurringExpense: { select: { id: true, endedAt: true } },
        _count: { select: { payments: true } },
      },
    });
    const bill = premium.recurringExpense;
    if (!bill) return;
    const ended =
      premium.status !== PremiumStatus.ACTIVE ||
      premium.openingPaidCount + premium._count.payments >=
        premium.totalPremiums;
    if (ended !== (bill.endedAt !== null))
      await tx.reccuringExpenses.update({
        where: { id: bill.id },
        data: { endedAt: ended ? new Date() : null },
      });
  }

  private checkPaidCount(paid: number, totalPremiums: number) {
    if (paid > totalPremiums)
      throw new BadRequestException(
        `That is ${paid} premiums paid, more than the policy's ${totalPremiums}`,
      );
  }

  /** Retrying with the same client `id` returns the premium already created. */
  async create(userId: string, dto: CreatePremiumDto) {
    return createWithClientId(
      dto.id,
      {
        owned: (id) => nullIfNotFound(this.findOne(userId, id)),
        exists: async (id) =>
          (await this.prisma.premium.count({ where: { id } })) > 0,
      },
      () => this.insert(userId, dto),
    );
  }

  private async insert(userId: string, dto: CreatePremiumDto) {
    if (dto.recurringExpenseId && dto.bill)
      throw new BadRequestException(
        'Attach an existing bill or make a new one, not both',
      );
    const amount = this.positive(dto.amount);
    const firstDueDate = this.date(dto.firstDueDate);
    const maturityDate = dto.maturityDate ? this.date(dto.maturityDate) : null;
    const maturityAmount = decimalOrNull(dto.maturityAmount);
    this.checkMaturity(firstDueDate, maturityDate, maturityAmount);

    const created = await this.prisma.$transaction(async (tx) => {
      await assertOwnsBook(tx, userId, dto.bookId, { lock: true });
      const categoryId = dto.categoryId
        ? await this.category(tx, userId, dto.categoryId)
        : null;
      const premium = await tx.premium.create({
        data: {
          id: dto.id,
          bookId: dto.bookId,
          name: dto.name,
          provider: dto.provider || null,
          policyNumber: dto.policyNumber || null,
          amount,
          frequency: dto.frequency,
          firstDueDate,
          totalPremiums: dto.totalPremiums,
          maturityDate,
          maturityAmount,
          faceAmount: decimalOrNull(dto.faceAmount),
          graceDays: dto.graceDays ?? defaultGraceDays(dto.frequency),
          categoryId,
          notes: dto.notes || null,
        },
      });

      const imported = dto.recurringExpenseId
        ? await this.attach(tx, userId, premium, dto.recurringExpenseId)
        : sumOf([]);
      const opening = this.opening(dto, amount, imported);
      if (opening)
        await tx.premium.update({ where: { id: premium.id }, data: opening });
      const paid = (opening?.openingPaidCount ?? 0) + imported.count;
      this.checkPaidCount(paid, dto.totalPremiums);

      if (dto.bill) {
        if (paid >= dto.totalPremiums)
          throw new BadRequestException(
            'Every premium is already paid, so it needs no bill',
          );
        const kind = dto.bill.kind ?? RecurringKind.EXPENSE;
        if (kind === RecurringKind.EXPENSE && !categoryId)
          throw new BadRequestException('Pick a category for its bill');
        // The bill is next due when the policy's next unpaid premium is.
        const nextDue = premiumDueDate(firstDueDate, dto.frequency, paid + 1);
        const billId = await this.bills.insertInTx(tx, userId, {
          bookId: dto.bookId,
          name: dto.name,
          amount: amount.toFixed(2),
          frequency: dto.frequency,
          kind,
          categoryId: categoryId ?? undefined,
          walletId: dto.bill.walletId,
          transferToWalletId: dto.bill.transferToWalletId,
          nextDueDate: new Date(`${nextDue}T00:00:00.000Z`),
        });
        await tx.premium.update({
          where: { id: premium.id },
          data: { recurringExpenseId: billId },
        });
      }
      await this.syncBillEnd(tx, premium.id);
      return { id: premium.id, importedCount: imported.count };
    });

    return {
      ...(await this.findOne(userId, created.id)),
      // How many of the attached bill's earlier payments were imported.
      importedCount: created.importedCount,
    };
  }

  async findAll(userId: string, dto: PremiumQueryDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);
    const list = await this.prisma.premium.findMany({
      where: { bookId: dto.bookId, status: dto.status },
      include: PREMIUM_INCLUDE,
      orderBy: [{ status: 'asc' }, { firstDueDate: 'asc' }, { id: 'asc' }],
    });
    // Lists carry progress only; the payment history comes with the detail.
    return list.map((premium) => this.present(premium, false));
  }

  async findOne(userId: string, id: string) {
    return this.present(await this.premium(this.prisma, userId, id));
  }

  async summary(userId: string, bookId: string) {
    await assertOwnsBook(this.prisma, userId, bookId);
    const list = await this.prisma.premium.findMany({
      where: { bookId },
      include: {
        payments: true,
        recurringExpense: { select: { nextDueDate: true, endedAt: true } },
      },
    });
    const today = premiumToday();
    const zero = () => new Prisma.Decimal(0);
    const result = {
      activeCount: 0,
      totalPaid: zero(),
      pendingAmount: zero(),
      monthlyCommitment: zero(),
      expectedMaturity: zero(),
      dueSoonCount: 0,
      overdueCount: 0,
      missedPremiums: 0,
      nextDue: null as null | {
        premiumId: string;
        name: string;
        dueDate: string;
        amount: Prisma.Decimal;
      },
    };
    for (const premium of list) {
      if (premium.status !== PremiumStatus.ACTIVE) continue;
      const progress = premiumProgress(
        premium,
        today,
        premium.recurringExpense,
      );
      result.activeCount += 1;
      result.totalPaid = result.totalPaid.plus(progress.totalPaid);
      result.pendingAmount = result.pendingAmount.plus(progress.pendingAmount);
      if (progress.nextDueDate)
        result.monthlyCommitment = result.monthlyCommitment.plus(
          progress.monthlyEquivalent,
        );
      if (premium.maturityAmount)
        result.expectedMaturity = result.expectedMaturity.plus(
          premium.maturityAmount,
        );
      if (progress.isOverdue) {
        result.overdueCount += 1;
        result.missedPremiums += progress.missedCount;
      } else if (progress.isDueSoon || progress.isInGrace)
        result.dueSoonCount += 1;
      if (
        progress.nextDueDate &&
        (!result.nextDue || progress.nextDueDate < result.nextDue.dueDate)
      )
        result.nextDue = {
          premiumId: premium.id,
          name: premium.name,
          dueDate: progress.nextDueDate,
          amount: premium.amount,
        };
    }
    return result;
  }

  async update(userId: string, id: string, dto: UpdatePremiumDto) {
    await this.prisma.$transaction(async (tx) => {
      const premium = await this.premium(tx, userId, id, true);
      const recorded = premium.payments.some(
        (payment) => payment.source === PremiumPaymentSource.RECORDED,
      );
      const amount =
        dto.amount === undefined ? undefined : this.positive(dto.amount);
      const firstDueDate =
        dto.firstDueDate === undefined
          ? undefined
          : this.date(dto.firstDueDate);
      const frequency = dto.frequency ?? premium.frequency;
      const relinking =
        dto.recurringExpenseId !== undefined &&
        dto.recurringExpenseId !== premium.recurringExpenseId;

      if (
        firstDueDate &&
        firstDueDate.getTime() !== premium.firstDueDate.getTime() &&
        recorded
      )
        throw new BadRequestException(
          'The first due date cannot change after a premium is recorded',
        );
      if (frequency !== premium.frequency) {
        if (recorded)
          throw new BadRequestException(
            'How often it is paid cannot change after a premium is recorded',
          );
        if (premium.recurringExpenseId && !relinking)
          throw new BadRequestException(
            'Detach its bill to change how often it is paid',
          );
      }
      const maturityDate =
        dto.maturityDate === undefined
          ? undefined
          : dto.maturityDate === null
            ? null
            : this.date(dto.maturityDate);
      const maturityAmount = decimalOrNull(dto.maturityAmount);
      this.checkMaturity(
        firstDueDate ?? premium.firstDueDate,
        maturityDate === undefined ? premium.maturityDate : maturityDate,
        maturityAmount,
      );
      const categoryId =
        dto.categoryId === undefined
          ? undefined
          : dto.categoryId === null
            ? null
            : await this.category(tx, userId, dto.categoryId);

      if (relinking) {
        if (premium.recurringExpenseId) {
          if (dto.recurringExpenseId !== null)
            throw new BadRequestException('Detach its current bill first');
          // Imported payments came with the bill; the ones recorded in the app stay.
          await tx.premiumPayment.deleteMany({
            where: { premiumId: id, source: PremiumPaymentSource.IMPORTED },
          });
          await tx.premium.update({
            where: { id },
            data: { recurringExpenseId: null },
          });
        } else if (dto.recurringExpenseId) {
          await this.attach(
            tx,
            userId,
            { ...premium, amount: amount ?? premium.amount, frequency },
            dto.recurringExpenseId,
          );
        }
      }

      const updated = await tx.premium.update({
        where: { id },
        data: {
          name: dto.name,
          provider: textOrNull(dto.provider),
          policyNumber: textOrNull(dto.policyNumber),
          notes: textOrNull(dto.notes),
          maturityDate,
          maturityAmount,
          faceAmount: decimalOrNull(dto.faceAmount),
          graceDays: dto.graceDays,
          categoryId,
          amount,
          frequency: dto.frequency,
          firstDueDate,
          totalPremiums: dto.totalPremiums,
        },
        include: { payments: { select: { amount: true } } },
      });

      const opening = this.opening(
        dto,
        new Prisma.Decimal(updated.amount),
        sumOf(updated.payments),
      );
      if (opening) await tx.premium.update({ where: { id }, data: opening });
      this.checkPaidCount(
        (opening?.openingPaidCount ?? updated.openingPaidCount) +
          updated.payments.length,
        updated.totalPremiums,
      );

      if (updated.recurringExpenseId) {
        await this.bills.syncFromPremiumInTx(tx, updated.recurringExpenseId, {
          name: dto.name,
          amount,
        });
        // A new amount changes what its sinking fund saves towards.
        if (amount) await this.allocation.reconcileBook(tx, updated.bookId);
      }
      await this.syncBillEnd(tx, id);
    });
    return this.findOne(userId, id);
  }

  /**
   * Pays the next premium. A premium with a bill is paid by marking the bill paid, now and from
   * the bill's wallet, so the bill's due date and sinking fund move on with it. One without a
   * bill posts its own EXPENSE on the date given.
   */
  async pay(userId: string, id: string, dto: PayPremiumDto) {
    const premium = await this.premium(this.prisma, userId, id);
    if (premium.recurringExpenseId) {
      if (dto.date || dto.walletId || dto.postedAt)
        throw new BadRequestException(
          `${premium.name} is paid by its bill, now and from the bill's wallet. Leave out the date and wallet`,
        );
      await this.bills.markPaid(userId, premium.recurringExpenseId);
      return this.findOne(userId, id);
    }
    if (!dto.date)
      throw new BadRequestException('Send the date the premium was paid');
    const { postedAt } = this.payment({
      date: dto.date,
      postedAt: dto.postedAt,
    });

    await this.prisma.$transaction(async (tx) => {
      const locked = await this.premium(tx, userId, id, true);
      if (locked.recurringExpenseId)
        throw new BadRequestException(
          `${locked.name} is now paid by its bill. Pay it again from there`,
        );
      const payable = await payablePremium(tx, id);
      if (!locked.categoryId)
        throw new BadRequestException(
          `Pick a category for ${locked.name} first`,
        );
      const cash = await placeRow(tx, userId, {
        bookId: locked.bookId,
        walletId: dto.walletId,
        date: postedAt,
      });
      const premiumNo = payable.openingPaidCount + payable.recordedCount + 1;
      const row = await tx.transaction.create({
        data: {
          bookId: locked.bookId,
          type: TransactionType.EXPENSE,
          amount: locked.amount,
          date: cash.date,
          categoryId: locked.categoryId,
          paymentMethodId: cash.paymentMethodId,
          walletId: cash.walletId,
          remark: this.remark(
            `Premium ${premiumNo}/${locked.totalPremiums} · ${locked.name}`,
            dto.notes,
          ),
        },
      });
      await this.allocation.consumeUnallocated(
        tx,
        locked.bookId,
        new Prisma.Decimal(row.amount),
        row.id,
      );
      await recordPremiumPayment(tx, payable, {
        transactionId: row.id,
        amount: row.amount,
        date: row.date,
      });
      await this.balance.updateBookBalance(tx, locked.bookId);
    });
    return this.findOne(userId, id);
  }

  /**
   * Undoes the latest payment recorded in the app: its expense (or transfer) is deleted, giving
   * back the unallocated money it used, and a bill payment puts the bill's due date and its
   * sinking fund's saved money back as they were. Imported payments can't be undone here.
   */
  async reversePayment(userId: string, id: string, paymentId: string) {
    await this.prisma.$transaction(async (tx) => {
      const premium = await this.premium(tx, userId, id, true);
      if (premium.status !== PremiumStatus.ACTIVE)
        throw new BadRequestException(
          `${premium.name} has paid out. Reopen it first`,
        );
      const payment = premium.payments.find((item) => item.id === paymentId);
      if (!payment) throw new NotFoundException('Payment not found');
      if (payment.source !== PremiumPaymentSource.RECORDED)
        throw new BadRequestException(
          "A payment imported from its bill can't be reversed here",
        );
      const latest = [...premium.payments].sort(paymentOrder).at(-1);
      if (latest?.id !== payment.id)
        throw new BadRequestException(
          'Only the latest payment can be reversed',
        );

      const row = await tx.transaction.findUniqueOrThrow({
        where: { id: payment.transactionId },
        select: { id: true, transferId: true },
      });
      if (row.transferId)
        // Deleting the transfer deletes its legs, and so this payment.
        await this.transfers.removeInTx(tx, userId, row.transferId);
      else {
        await this.allocation.restoreConsumed(tx, [row.id]);
        await tx.transaction.delete({ where: { id: row.id } });
      }

      const bill = premium.recurringExpense;
      if (bill && payment.previousDueDate) {
        const fund = bill.sinkingFund;
        if (fund && payment.fundReleased !== null) {
          await this.allocation.releaseFundDepositsSince(
            tx,
            fund.id,
            payment.createdAt,
          );
          await tx.sinkingFund.update({
            where: { id: fund.id },
            data: {
              savedAmount: payment.fundReleased,
              deadline: payment.previousDueDate,
              cycleStartedAt: payment.previousCycleStartedAt,
            },
          });
        }
        await tx.reccuringExpenses.update({
          where: { id: bill.id },
          data: {
            nextDueDate: payment.previousDueDate,
            status: ExpenseStatus.UNPAID,
          },
        });
      }
      await this.syncBillEnd(tx, id);
      await this.balance.updateBookBalance(tx, premium.bookId);
    });
    return this.findOne(userId, id);
  }

  /**
   * Records the policy's payout (at maturity, or on surrender) as cash in. Like a DPS payout it
   * isn't ordinary income and isn't allocated. Its bill stops being due.
   */
  async close(userId: string, id: string, dto: ClosePremiumDto) {
    const amount = this.positive(dto.amount, 'Payout amount');
    const { date, postedAt } = this.payment(dto);
    await this.prisma.$transaction(async (tx) => {
      const premium = await this.premium(tx, userId, id, true);
      if (premium.status !== PremiumStatus.ACTIVE)
        throw new BadRequestException(
          `The payout of ${premium.name} is already recorded`,
        );
      if (date < premium.firstDueDate)
        throw new BadRequestException(
          'The payout cannot be before the first premium',
        );
      if (
        dto.kind === PremiumStatus.MATURED &&
        premium.maturityDate &&
        dto.date < dateOnly(premium.maturityDate)
      )
        throw new BadRequestException(
          `${premium.name} matures on ${dateOnly(premium.maturityDate)}. Record it as surrendered instead`,
        );
      const cash = await placeRow(tx, userId, {
        bookId: premium.bookId,
        walletId: dto.walletId,
        date: postedAt,
      });
      await tx.transaction.create({
        data: {
          bookId: premium.bookId,
          premiumPayoutId: premium.id,
          type: TransactionType.INCOME,
          amount,
          date: cash.date,
          paymentMethodId: cash.paymentMethodId,
          walletId: cash.walletId,
          remark: this.remark(
            `${dto.kind === PremiumStatus.MATURED ? 'Maturity' : 'Surrender'} payout · ${premium.name}`,
            dto.notes,
          ),
        },
      });
      await tx.premium.update({
        where: { id },
        data: { status: dto.kind, closedDate: date, payoutAmount: amount },
      });
      await this.syncBillEnd(tx, id);
      await this.balance.updateBookBalance(tx, premium.bookId);
    });
    return this.findOne(userId, id);
  }

  /** Undoes the payout: deletes its cash row and makes the premium active again. */
  async reopen(userId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const premium = await this.premium(tx, userId, id, true);
      if (premium.status === PremiumStatus.ACTIVE)
        throw new BadRequestException(`${premium.name} has not paid out`);
      // A payout is never allocated, so nothing else points at it.
      await tx.transaction.deleteMany({ where: { premiumPayoutId: id } });
      await tx.premium.update({
        where: { id },
        data: {
          status: PremiumStatus.ACTIVE,
          closedDate: null,
          payoutAmount: null,
        },
      });
      await this.syncBillEnd(tx, id);
      await this.balance.updateBookBalance(tx, premium.bookId);
    });
    return this.findOne(userId, id);
  }

  /**
   * Deletes a premium and its payout. Its payments' expenses stay: they were real bill payments.
   * Its bill is left as it is: an ordinary bill, or ended if the policy was paid up.
   */
  async remove(userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const premium = await this.premium(tx, userId, id, true);
      await tx.transaction.deleteMany({ where: { premiumPayoutId: id } });
      await tx.premium.delete({ where: { id } });
      await this.balance.updateBookBalance(tx, premium.bookId);
      return { id };
    });
  }
}
