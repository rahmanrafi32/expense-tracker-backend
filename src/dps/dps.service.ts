import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Dps, DpsStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { BalanceService } from '../balance/balance.service';
import { AllocationService } from '../allocation/allocation.service';
import { postedAtFor } from '../common/posted-at';
import { assertWalletTakesRow } from '../wallet/wallet-guard';
import {
  CloseDpsDto,
  CreateDpsDto,
  DpsInstallmentDto,
  DpsPaymentDto,
  DpsQueryDto,
  UpdateDpsDto,
} from './dto/dps.dto';
import {
  dpsProgress,
  dpsToday,
  maturityDate,
  postingTime,
  serializeDps,
} from './dps-progress';

const decimalOrNull = (value: string | null | undefined) =>
  value === undefined
    ? undefined
    : value === null
      ? null
      : new Prisma.Decimal(value);

@Injectable()
export class DpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
    private readonly allocation: AllocationService,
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
   * A payment's calendar date and the moment its cash row is posted. With `postedAt` the device
   * decides both "today" and the time; without it (older apps) "today" and the time come from
   * the app time zone, as before.
   */
  private payment(dto: DpsPaymentDto) {
    const date = this.date(dto.date);
    if (dto.postedAt !== undefined)
      return { date, postedAt: postedAtFor(dto.date, dto.postedAt) };
    if (dto.date > dpsToday())
      throw new BadRequestException('Actual payments cannot be future dated');
    return { date, postedAt: postingTime(dto.date) };
  }

  private positive(value: string, field = 'Amount') {
    const amount = new Prisma.Decimal(value);
    if (amount.lte(0))
      throw new BadRequestException(`${field} must be greater than zero`);
    return amount;
  }

  private async book(
    tx: Prisma.TransactionClient,
    userId: string,
    bookId: string,
    lock = false,
  ) {
    if (lock)
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Book" WHERE "id" = ${bookId} AND "userId" = ${userId} FOR NO KEY UPDATE`,
      );
    const book = await tx.book.findFirst({ where: { id: bookId, userId } });
    if (!book) throw new NotFoundException('Book not found');
    return book;
  }

  /** Loads a DPS the user owns; with `lock`, takes the book lock first and re-reads it. */
  private async dps(
    tx: Prisma.TransactionClient,
    userId: string,
    id: string,
    lock = false,
  ) {
    const found = await tx.dps.findFirst({
      where: { id, book: { userId } },
      select: { bookId: true },
    });
    if (!found) throw new NotFoundException('DPS not found');
    await this.book(tx, userId, found.bookId, lock);
    const dps = await tx.dps.findFirst({
      where: { id, book: { userId } },
      include: { installments: true },
    });
    if (!dps) throw new NotFoundException('DPS not found');
    return dps;
  }

  private async paymentMethod(
    tx: Prisma.TransactionClient,
    userId: string,
    paymentMethodId: string,
  ) {
    const method = await tx.paymentMethod.findFirst({
      where: {
        id: paymentMethodId,
        OR: [{ userId }, { isDefault: true, userId: null }],
      },
    });
    if (!method) throw new BadRequestException('Payment method not found');
    return method;
  }

  /** Restores the unallocated cash a transaction consumed, then deletes it. */
  private async reverse(tx: Prisma.TransactionClient, transactionId: string) {
    const consumptions = await tx.allocationConsumption.findMany({
      where: { transactionId },
    });
    for (const consumption of consumptions)
      await tx.allocationBatch.update({
        where: { id: consumption.batchId },
        data: { unallocatedAmount: { increment: consumption.amount } },
      });
    await tx.transaction.delete({ where: { id: transactionId } });
  }

  /** The transaction keeps its DPS context; the user's note is added to it, not swapped in. */
  private remark(base: string, notes?: string) {
    const note = notes?.trim();
    return note ? `${base} · ${note}` : base;
  }

  private checkMaturity(maturityAmount: Prisma.Decimal | null | undefined) {
    if (maturityAmount && maturityAmount.lte(0))
      throw new BadRequestException(
        'Maturity amount must be greater than zero',
      );
  }

  async create(userId: string, dto: CreateDpsDto) {
    const installmentAmount = this.positive(
      dto.installmentAmount,
      'Installment amount',
    );
    const startDate = this.date(dto.startDate);
    const maturityAmount = decimalOrNull(dto.maturityAmount);
    this.checkMaturity(maturityAmount);
    return this.prisma.$transaction(async (tx) => {
      await this.book(tx, userId, dto.bookId, true);
      const dps = await tx.dps.create({
        data: {
          bookId: dto.bookId,
          bankName: dto.bankName,
          accountLabel: dto.accountLabel || null,
          installmentAmount,
          tenureMonths: dto.tenureMonths,
          startDate,
          interestRate: decimalOrNull(dto.interestRate),
          maturityAmount,
          notes: dto.notes || null,
        },
        include: { installments: true },
      });
      return serializeDps(dps);
    });
  }

  async findAll(userId: string, dto: DpsQueryDto) {
    await this.book(this.prisma, userId, dto.bookId);
    const list = await this.prisma.dps.findMany({
      where: { bookId: dto.bookId, status: dto.status },
      include: { installments: true },
      orderBy: [{ status: 'asc' }, { startDate: 'asc' }, { id: 'asc' }],
    });
    // Lists carry progress only; the installment history comes with the detail.
    return list.map((dps) => serializeDps(dps, { withInstallments: false }));
  }

  async findOne(userId: string, id: string) {
    return serializeDps(await this.dps(this.prisma, userId, id));
  }

  async summary(userId: string, bookId: string) {
    await this.book(this.prisma, userId, bookId);
    const list = await this.prisma.dps.findMany({
      where: { bookId },
      include: { installments: true },
    });
    const today = dpsToday();
    const result = {
      activeCount: 0,
      totalDeposited: new Prisma.Decimal(0),
      monthlyCommitment: new Prisma.Decimal(0),
      expectedMaturity: new Prisma.Decimal(0),
      dueSoonCount: 0,
      overdueCount: 0,
      missedInstallments: 0,
      nextDue: null as null | {
        dpsId: string;
        bankName: string;
        dueDate: string;
        amount: Prisma.Decimal;
      },
    };
    for (const dps of list) {
      if (dps.status !== DpsStatus.ACTIVE) continue;
      const progress = dpsProgress(dps, today);
      result.activeCount += 1;
      result.totalDeposited = result.totalDeposited.plus(
        progress.totalDeposited,
      );
      if (progress.nextDueDate)
        result.monthlyCommitment = result.monthlyCommitment.plus(
          dps.installmentAmount,
        );
      if (progress.expectedMaturityAmount)
        result.expectedMaturity = result.expectedMaturity.plus(
          progress.expectedMaturityAmount,
        );
      if (progress.isOverdue) {
        result.overdueCount += 1;
        result.missedInstallments += progress.missedCount;
      } else if (progress.isDueSoon) result.dueSoonCount += 1;
      if (
        progress.nextDueDate &&
        (!result.nextDue || progress.nextDueDate < result.nextDue.dueDate)
      )
        result.nextDue = {
          dpsId: dps.id,
          bankName: dps.bankName,
          dueDate: progress.nextDueDate,
          amount: dps.installmentAmount,
        };
    }
    return result;
  }

  async update(userId: string, id: string, dto: UpdateDpsDto) {
    return this.prisma.$transaction(async (tx) => {
      const dps = await this.dps(tx, userId, id, true);
      const installmentAmount =
        dto.installmentAmount === undefined
          ? undefined
          : this.positive(dto.installmentAmount, 'Installment amount');
      const startDate =
        dto.startDate === undefined ? undefined : this.date(dto.startDate);
      const scheduleChanged =
        (installmentAmount &&
          !installmentAmount.equals(dps.installmentAmount)) ||
        (dto.tenureMonths !== undefined &&
          dto.tenureMonths !== dps.tenureMonths) ||
        (startDate && startDate.getTime() !== dps.startDate.getTime());
      if (scheduleChanged && dps.installments.length)
        throw new BadRequestException(
          'Installment amount, tenure and start date cannot change after an installment is recorded',
        );
      const maturityAmount = decimalOrNull(dto.maturityAmount);
      this.checkMaturity(maturityAmount);
      const updated = await tx.dps.update({
        where: { id },
        data: {
          bankName: dto.bankName,
          accountLabel:
            dto.accountLabel === undefined
              ? undefined
              : dto.accountLabel || null,
          notes: dto.notes === undefined ? undefined : dto.notes || null,
          interestRate: decimalOrNull(dto.interestRate),
          maturityAmount,
          installmentAmount,
          tenureMonths: dto.tenureMonths,
          startDate,
        },
        include: { installments: true },
      });
      return serializeDps(updated);
    });
  }

  /**
   * Deletes a DPS with its whole history: every installment and payout transaction is reversed
   * (restoring the unallocated cash it consumed), then the balance is recalculated.
   */
  async remove(userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const dps = await this.dps(tx, userId, id, true);
      const transactions = await tx.transaction.findMany({
        where: { dpsId: id },
        select: { id: true },
      });
      // Deleting a transaction also deletes its installment row (cascade).
      for (const transaction of transactions)
        await this.reverse(tx, transaction.id);
      await tx.dps.delete({ where: { id } });
      await this.balance.updateBookBalance(tx, dps.bookId);
      return { id };
    });
  }

  private assertActive(dps: Dps) {
    if (dps.status !== DpsStatus.ACTIVE)
      throw new BadRequestException('This DPS is closed. Reopen it first.');
  }

  async payInstallment(userId: string, id: string, dto: DpsInstallmentDto) {
    const amount = this.positive(dto.amount);
    // A zero fine is no fine.
    const fine = new Prisma.Decimal(dto.fineAmount ?? 0);
    const fineAmount = fine.isZero() ? null : fine;
    const { date, postedAt } = this.payment(dto);
    return this.prisma.$transaction(async (tx) => {
      const dps = await this.dps(tx, userId, id, true);
      this.assertActive(dps);
      const installmentNo = dps.installments.length + 1;
      if (installmentNo > dps.tenureMonths)
        throw new BadRequestException('Every installment is already paid');
      const method = await this.paymentMethod(tx, userId, dto.paymentMethodId);
      const cash = await assertWalletTakesRow(tx, {
        bookId: dps.bookId,
        paymentMethodId: method.id,
        date: postedAt,
      });
      const total = fineAmount ? amount.plus(fineAmount) : amount;
      const transaction = await tx.transaction.create({
        data: {
          bookId: dps.bookId,
          dpsId: dps.id,
          type: 'EXPENSE',
          amount: total,
          date: cash.date,
          paymentMethodId: method.id,
          walletId: cash.walletId,
          remark: this.remark(
            `DPS installment ${installmentNo}/${dps.tenureMonths} · ${dps.bankName}`,
            dto.notes,
          ),
        },
      });
      await this.allocation.consumeUnallocated(
        tx,
        dps.bookId,
        total,
        transaction.id,
      );
      await tx.dpsInstallment.create({
        data: {
          dpsId: dps.id,
          installmentNo,
          amount,
          fineAmount,
          date,
          notes: dto.notes || null,
          transactionId: transaction.id,
        },
      });
      await this.balance.updateBookBalance(tx, dps.bookId);
      return serializeDps(await this.dps(tx, userId, id));
    });
  }

  async reverseInstallment(userId: string, id: string, installmentId: string) {
    return this.prisma.$transaction(async (tx) => {
      const dps = await this.dps(tx, userId, id, true);
      this.assertActive(dps);
      const installment = dps.installments.find(
        (item) => item.id === installmentId,
      );
      if (!installment) throw new NotFoundException('Installment not found');
      if (installment.installmentNo !== dps.installments.length)
        throw new BadRequestException(
          'Only the latest installment can be reversed',
        );
      await tx.dpsInstallment.delete({ where: { id: installmentId } });
      await this.reverse(tx, installment.transactionId);
      await this.balance.updateBookBalance(tx, dps.bookId);
      return serializeDps(await this.dps(tx, userId, id));
    });
  }

  async close(userId: string, id: string, dto: CloseDpsDto) {
    const amount = this.positive(dto.amount, 'Payout amount');
    const { date, postedAt } = this.payment(dto);
    return this.prisma.$transaction(async (tx) => {
      const dps = await this.dps(tx, userId, id, true);
      this.assertActive(dps);
      if (date < dps.startDate)
        throw new BadRequestException('Payout cannot precede the start date');
      if (
        dto.kind === DpsStatus.MATURED &&
        dto.date < maturityDate(dps.startDate, dps.tenureMonths)
      )
        throw new BadRequestException(
          'A DPS matures on its maturity date. Close it as encashed instead.',
        );
      const method = await this.paymentMethod(tx, userId, dto.paymentMethodId);
      const cash = await assertWalletTakesRow(tx, {
        bookId: dps.bookId,
        paymentMethodId: method.id,
        date: postedAt,
      });
      // Payout cash is not income to allocate, the same as incoming loan cash.
      await tx.transaction.create({
        data: {
          bookId: dps.bookId,
          dpsId: dps.id,
          type: 'INCOME',
          amount,
          date: cash.date,
          paymentMethodId: method.id,
          walletId: cash.walletId,
          remark: this.remark(
            `DPS ${dto.kind === DpsStatus.MATURED ? 'maturity' : 'encashment'} · ${dps.bankName}`,
            dto.notes,
          ),
        },
      });
      await tx.dps.update({
        where: { id },
        data: { status: dto.kind, closedDate: date, payoutAmount: amount },
      });
      await this.balance.updateBookBalance(tx, dps.bookId);
      return serializeDps(await this.dps(tx, userId, id));
    });
  }

  async reopen(userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const dps = await this.dps(tx, userId, id, true);
      if (dps.status === DpsStatus.ACTIVE)
        throw new BadRequestException('This DPS is not closed');
      const payouts = await tx.transaction.findMany({
        where: { dpsId: id, type: 'INCOME' },
        select: { id: true },
      });
      for (const payout of payouts) await this.reverse(tx, payout.id);
      await tx.dps.update({
        where: { id },
        data: {
          status: DpsStatus.ACTIVE,
          closedDate: null,
          payoutAmount: null,
        },
      });
      await this.balance.updateBookBalance(tx, dps.bookId);
      return serializeDps(await this.dps(tx, userId, id));
    });
  }
}
