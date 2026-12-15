import { walletIdOfMethod } from '../wallet/wallet-guard';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import dayjs from 'dayjs';

import { PrismaService } from '../database/prisma.service';
import { CreateAllocationDto } from './dto/create-allocation.dto';
import { EXPENSE_FREQUENCY_MONTHS } from '../recurring-expense/constants/expense-frequency.constants';
import { assertOwnsBook } from '../book/book-access';

/** The built-in category of automatic emergency repayments. */
const EMERGENCY_REPAYMENT_CATEGORY_ID = '21810011-c156-4f60-a772-768abd6e7566';
/** The payment method of a repayment whose money came from no transaction (open issue D5). */

@Injectable()
export class AllocationService {
  constructor(private readonly prisma: PrismaService) {}

  private async calculateSinkingFundRequirement(
    tx: Prisma.TransactionClient,
    fund: {
      id: string;
      targetAmount: Prisma.Decimal;
      savedAmount: Prisma.Decimal;
      deadline: Date;
      cycleStartedAt: Date | null;
      createdAt: Date;
      recurringExpense: {
        frequency: keyof typeof EXPENSE_FREQUENCY_MONTHS;
      } | null;
    },
    allocationDate: Date,
  ) {
    const targetAmount = new Prisma.Decimal(fund.targetAmount);
    const savedAmount = new Prisma.Decimal(fund.savedAmount);

    const remainingAmount = Prisma.Decimal.max(
      targetAmount.minus(savedAmount),
      new Prisma.Decimal(0),
    );

    if (remainingAmount.isZero()) {
      return {
        remainingAmount,
        normalMonthlyAmount: new Prisma.Decimal(0),
        requiredMonthlyAmount: new Prisma.Decimal(0),
        alreadyAllocatedThisPeriod: new Prisma.Decimal(0),
        allocationRequired: new Prisma.Decimal(0),
      };
    }

    const allocationDay = dayjs(allocationDate).startOf('month');
    const cycleStartedAt = dayjs(fund.cycleStartedAt ?? fund.createdAt);

    if (dayjs(allocationDate).isBefore(cycleStartedAt)) {
      return {
        remainingAmount,
        alreadyAllocatedThisPeriod: new Prisma.Decimal(0),
        allocationRequired: new Prisma.Decimal(0),
      };
    }

    let monthlyCapacity: Prisma.Decimal;

    if (fund.recurringExpense) {
      const frequencyMonths =
        EXPENSE_FREQUENCY_MONTHS[fund.recurringExpense.frequency];

      if (!frequencyMonths || frequencyMonths <= 0) {
        return {
          remainingAmount,
          alreadyAllocatedThisPeriod: new Prisma.Decimal(0),
          allocationRequired: new Prisma.Decimal(0),
        };
      }

      monthlyCapacity = Prisma.Decimal.min(
        targetAmount.div(frequencyMonths).toDecimalPlaces(2),
        remainingAmount,
      );
    } else {
      const monthsRemaining = dayjs(fund.deadline)
        .startOf('day')
        .diff(dayjs(allocationDate).startOf('day'), 'month', true);
      monthlyCapacity =
        monthsRemaining < 1
          ? remainingAmount
          : remainingAmount
              .div(new Prisma.Decimal(monthsRemaining))
              .toDecimalPlaces(2);
    }

    const currentPeriodStart = cycleStartedAt.isAfter(allocationDay)
      ? cycleStartedAt
      : allocationDay;
    const currentPeriodEnd = allocationDay.add(1, 'month');

    const deposits = await tx.sinkingFundDeposit.aggregate({
      where: {
        sinkingFundId: fund.id,
        date: {
          gte: currentPeriodStart.toDate(),
          lt: currentPeriodEnd.toDate(),
        },
      },
      _sum: {
        amount: true,
      },
    });

    const alreadyAllocatedThisPeriod =
      deposits._sum.amount ?? new Prisma.Decimal(0);

    const allocationRequired = Prisma.Decimal.max(
      monthlyCapacity.minus(alreadyAllocatedThisPeriod),
      new Prisma.Decimal(0),
    );

    return {
      remainingAmount,
      alreadyAllocatedThisPeriod,
      allocationRequired,
    };
  }

  async create(userId: string, dto: CreateAllocationDto) {
    await assertOwnsBook(this.prisma, userId, dto.bookId);

    const amount = new Prisma.Decimal(dto.amount);

    if (amount.isNegative()) {
      throw new BadRequestException('Amount cannot be negative');
    }

    if (amount.isZero()) {
      throw new BadRequestException('Amount must be greater than zero');
    }

    const allocationDate = dto.date
      ? dayjs(dto.date).toDate()
      : dayjs().toDate();

    if (Number.isNaN(allocationDate.getTime())) {
      throw new BadRequestException('Invalid allocation date');
    }

    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      return this.allocate(tx, dto.bookId, amount, allocationDate, dto.note);
    });
  }

  /**
   * Allocates money that arrived in a book: first to its emergency-fund debt, then to sinking
   * funds and goals; the rest stays unallocated.
   *
   * Income pays the emergency debt by turning that part of the income row into a repayment.
   * Pass `transfer` when the money came from a transfer: the transfer's TRANSFER_IN leg must stay
   * whole and never become income, so only the repayment entry is written, on the transfer's
   * target wallet; the leg already carries the cash.
   */
  async allocate(
    tx: Prisma.TransactionClient,
    bookId: string,
    amount: Prisma.Decimal,
    allocationDate: Date,
    note?: string,
    sourceTransactionId?: string,
    transfer?: RepaymentWallet,
  ) {
    if (amount.isNegative()) {
      throw new BadRequestException('Amount cannot be negative');
    }

    if (amount.isZero()) {
      throw new BadRequestException('Amount must be greater than zero');
    }

    if (Number.isNaN(allocationDate.getTime())) {
      throw new BadRequestException('Invalid allocation date');
    }

    if (sourceTransactionId) {
      const existingBatch = await tx.allocationBatch.findFirst({
        where: {
          sourceTransactionId,
        },
        include: {
          allocations: {
            include: {
              sinkingFund: {
                select: {
                  id: true,
                  name: true,
                },
              },
              goal: {
                select: {
                  id: true,
                  name: true,
                },
              },
              emergencyFund: {
                select: {
                  id: true,
                  amount: true,
                  type: true,
                },
              },
            },
          },
        },
      });

      if (existingBatch) {
        return existingBatch;
      }
    }

    const batch = await tx.allocationBatch.create({
      data: {
        bookId,
        amount,
        allocatedAmount: new Prisma.Decimal(0),
        unallocatedAmount: amount,
        date: allocationDate,
        note,
        ...(sourceTransactionId && {
          sourceTransactionId,
        }),
      },
    });

    let remaining = new Prisma.Decimal(amount);
    let allocatedAmount = new Prisma.Decimal(0);

    const emergencyTotals = await tx.emergencyFund.groupBy({
      by: ['type'],
      where: {
        bookId,
      },
      _sum: {
        amount: true,
      },
    });

    const totalBorrowed =
      emergencyTotals.find((item) => item.type === 'WITHDRAWAL')?._sum.amount ??
      new Prisma.Decimal(0);

    const totalRepaid =
      emergencyTotals.find((item) => item.type === 'REPAYMENT')?._sum.amount ??
      new Prisma.Decimal(0);

    const emergencyOutstanding = Prisma.Decimal.max(
      totalBorrowed.minus(totalRepaid),
      new Prisma.Decimal(0),
    );

    if (remaining.gt(0) && emergencyOutstanding.gt(0)) {
      const emergencyAllocation = Prisma.Decimal.min(
        remaining,
        emergencyOutstanding,
      );

      if (emergencyAllocation.gt(0)) {
        // The repayment stays in the wallet the money arrived in.
        const repayment = await this.repaymentWallet(
          tx,
          bookId,
          allocationDate,
          sourceTransactionId,
          transfer,
        );
        const repaymentMethodId = repayment.paymentMethodId;
        const repaymentWalletId = repayment.walletId;
        const emergencyFund = await tx.emergencyFund.create({
          data: {
            bookId,
            categoryId: EMERGENCY_REPAYMENT_CATEGORY_ID,
            paymentMethodId: repaymentMethodId,
            walletId: repaymentWalletId,
            type: 'REPAYMENT',
            amount: emergencyAllocation,
            remark: 'Automatic emergency fund repayment',
            date: allocationDate,
          },
        });

        await tx.reserveAllocation.create({
          data: {
            batchId: batch.id,
            type: 'EMERGENCY_REPAYMENT',
            amount: emergencyAllocation,
            emergencyFundId: emergencyFund.id,
            note: 'Automatic emergency fund repayment allocation',
          },
        });

        if (!transfer) {
          await tx.transaction.create({
            data: {
              bookId,
              type: 'INCOME',
              amount: emergencyAllocation,
              remark: 'Emergency fund repayment',
              date: allocationDate,
              categoryId: EMERGENCY_REPAYMENT_CATEGORY_ID,
              paymentMethodId: repaymentMethodId,
              walletId: repaymentWalletId,
              emergencyFundId: emergencyFund.id,
            },
          });

          if (sourceTransactionId) {
            const sourceTransaction = await tx.transaction.update({
              where: { id: sourceTransactionId },
              data: { amount: { decrement: emergencyAllocation } },
              select: { amount: true },
            });

            if (new Prisma.Decimal(sourceTransaction.amount).isZero()) {
              await tx.transaction.delete({
                where: { id: sourceTransactionId },
              });
            }
          }
        }

        remaining = remaining.minus(emergencyAllocation);
        allocatedAmount = allocatedAmount.plus(emergencyAllocation);
      }
    }

    await tx.allocationBatch.update({
      where: { id: batch.id },
      data: {
        allocatedAmount,
        unallocatedAmount: remaining,
      },
    });

    await this.reconcileBook(tx, bookId, allocationDate, batch.id);

    // Goals get what is left of this money after the funds: what arrived (less any emergency
    // repayment), at most what the book still has unallocated. That is the same amount whichever
    // money paid the funds. It comes from this money first, then from older unallocated money.
    const sources = await this.unallocatedBatches(tx, bookId, batch.id);
    let goalBudget = Prisma.Decimal.min(
      remaining,
      sources.reduce(
        (total, source) => total.plus(source.unallocatedAmount),
        new Prisma.Decimal(0),
      ),
    );

    if (goalBudget.gt(0)) {
      const goals = await tx.goal.findMany({
        where: {
          bookId,
          deadline: {
            gte: allocationDate,
          },
        },
        orderBy: {
          deadline: 'asc',
        },
      });

      for (const goal of goals) {
        if (goalBudget.isZero()) break;

        const requiredAmount = Prisma.Decimal.max(
          new Prisma.Decimal(goal.targetAmount).minus(goal.savedAmount),
          new Prisma.Decimal(0),
        );
        const allocationAmount = Prisma.Decimal.min(goalBudget, requiredAmount);
        if (allocationAmount.lte(0)) continue;

        let toPlace = allocationAmount;
        for (const source of sources) {
          if (toPlace.isZero()) break;
          if (source.unallocatedAmount.lte(0)) continue;

          const contribution = Prisma.Decimal.min(
            source.unallocatedAmount,
            toPlace,
          );
          const reserve = await tx.reserveAllocation.create({
            data: {
              batchId: source.id,
              type: 'GOAL',
              amount: contribution,
              goalId: goal.id,
              note: `Automatic allocation for ${goal.name}`,
            },
          });
          await tx.goalDeposit.create({
            data: {
              goalId: goal.id,
              amount: contribution,
              date: allocationDate,
              note: 'Automatic allocation',
              reserveAllocationId: reserve.id,
            },
          });
          await tx.allocationBatch.update({
            where: { id: source.id },
            data: {
              allocatedAmount: { increment: contribution },
              unallocatedAmount: { decrement: contribution },
            },
          });

          source.unallocatedAmount =
            source.unallocatedAmount.minus(contribution);
          toPlace = toPlace.minus(contribution);
        }

        await tx.goal.update({
          where: { id: goal.id },
          data: { savedAmount: { increment: allocationAmount } },
        });
        goalBudget = goalBudget.minus(allocationAmount);
      }
    }

    return tx.allocationBatch.findUnique({
      where: {
        id: batch.id,
      },
      include: {
        allocations: {
          include: {
            sinkingFund: {
              select: {
                id: true,
                name: true,
              },
            },
            goal: {
              select: {
                id: true,
                name: true,
              },
            },
            emergencyFund: {
              select: {
                id: true,
                amount: true,
                type: true,
              },
            },
          },
        },
      },
    });
  }

  async consumeUnallocated(
    tx: Prisma.TransactionClient,
    bookId: string,
    amount: Prisma.Decimal,
    transactionId?: string,
  ) {
    if (amount.lte(0)) {
      return;
    }

    const batches = await tx.allocationBatch.findMany({
      where: { bookId, unallocatedAmount: { gt: 0 } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, unallocatedAmount: true },
    });

    let remaining = amount;
    for (const batch of batches) {
      if (remaining.isZero()) {
        break;
      }

      const consumed = Prisma.Decimal.min(
        remaining,
        new Prisma.Decimal(batch.unallocatedAmount),
      );

      await tx.allocationBatch.update({
        where: { id: batch.id },
        data: { unallocatedAmount: { decrement: consumed } },
      });

      if (transactionId) {
        await tx.allocationConsumption.create({
          data: { transactionId, batchId: batch.id, amount: consumed },
        });
      }
      remaining = remaining.minus(consumed);
    }
  }

  /**
   * The wallet of an automatic emergency repayment: the transfer's target wallet, else the
   * wallet of the income being allocated. Money allocated with no source row (a manual
   * allocation) goes in the main wallet. The payment method is only kept for apps from before
   * wallet ids: the source's, else none.
   */
  private async repaymentWallet(
    tx: Prisma.TransactionClient,
    bookId: string,
    date: Date,
    sourceTransactionId: string | undefined,
    transfer: RepaymentWallet | undefined,
  ): Promise<RepaymentWallet> {
    if (transfer) return transfer;
    if (sourceTransactionId) {
      const source = await tx.transaction.findUnique({
        where: { id: sourceTransactionId },
        select: { paymentMethodId: true, walletId: true },
      });
      if (source) {
        // Rows saved before they named a wallet are placed by their method, as before.
        const walletId =
          source.walletId ??
          (source.paymentMethodId
            ? await walletIdOfMethod(tx, {
                bookId,
                paymentMethodId: source.paymentMethodId,
                date,
              })
            : null);
        return { walletId, paymentMethodId: source.paymentMethodId };
      }
    }
    return { walletId: null, paymentMethodId: null };
  }

  /**
   * Gives back the unallocated money that `transactionIds` used (see `consumeUnallocated`), before
   * those transactions are deleted. Deleting them then removes the consumption rows.
   */
  async restoreConsumed(
    tx: Prisma.TransactionClient,
    transactionIds: readonly string[],
  ) {
    if (!transactionIds.length) return;
    const consumptions = await tx.allocationConsumption.findMany({
      where: { transactionId: { in: [...transactionIds] } },
      select: { batchId: true, amount: true },
    });
    for (const consumption of consumptions)
      await tx.allocationBatch.update({
        where: { id: consumption.batchId },
        data: { unallocatedAmount: { increment: consumption.amount } },
      });
  }

  /**
   * Undoes the allocation of the money `sourceTransactionId` brought in, before that transaction
   * is deleted:
   * - removes the goal and sinking-fund deposits it made and takes their amounts back out;
   * - removes the automatic emergency repayment it wrote;
   * - deletes the allocation batch.
   *
   * A deposit or repayment the user already removed by hand is skipped, because removing it
   * already corrected the balance. A sinking-fund deposit from a finished bill cycle is kept:
   * marking the bill paid spent it and reset the fund. A repayment paired with an income row
   * belongs to that income and is left alone. Unallocated money of this batch that later
   * expenses used stays spent.
   */
  async undoAllocation(
    tx: Prisma.TransactionClient,
    sourceTransactionId: string,
  ) {
    const batch = await tx.allocationBatch.findUnique({
      where: { sourceTransactionId },
      select: {
        id: true,
        allocations: {
          select: {
            emergencyFundId: true,
            goalDeposit: { select: { id: true, goalId: true, amount: true } },
            sinkingFundDeposit: {
              select: {
                id: true,
                sinkingFundId: true,
                amount: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });
    if (!batch) return;

    for (const allocation of batch.allocations) {
      const { goalDeposit, sinkingFundDeposit, emergencyFundId } = allocation;
      if (goalDeposit) {
        await tx.goalDeposit.delete({ where: { id: goalDeposit.id } });
        await tx.goal.update({
          where: { id: goalDeposit.goalId },
          data: { savedAmount: { decrement: goalDeposit.amount } },
        });
      }
      if (sinkingFundDeposit)
        await this.undoSinkingFundDeposit(tx, sinkingFundDeposit);
      if (
        emergencyFundId &&
        (await tx.transaction.count({ where: { emergencyFundId } })) === 0
      )
        await tx.emergencyFund.delete({ where: { id: emergencyFundId } });
    }

    await tx.allocationBatch.delete({ where: { id: batch.id } });
  }

  /**
   * Gives back what was saved in a sinking fund after `since`: its automatic deposits are removed
   * and their money returns to the batches it came from, as unallocated money. Used when a bill
   * payment is reversed, so the fund's previous cycle can be put back. Deposits made by hand
   * can't be traced to a batch, so they stop the reversal.
   */
  async releaseFundDepositsSince(
    tx: Prisma.TransactionClient,
    sinkingFundId: string,
    since: Date,
  ) {
    const deposits = await tx.sinkingFundDeposit.findMany({
      where: { sinkingFundId, createdAt: { gt: since } },
      select: {
        id: true,
        amount: true,
        reserveAllocation: { select: { id: true, batchId: true } },
      },
    });
    const automatic = deposits.flatMap(({ reserveAllocation, ...deposit }) =>
      reserveAllocation ? [{ ...deposit, allocation: reserveAllocation }] : [],
    );
    if (automatic.length !== deposits.length)
      throw new BadRequestException(
        'Money was added to its sinking fund by hand since this payment. Remove that deposit first',
      );
    for (const { allocation, ...deposit } of automatic) {
      await tx.sinkingFundDeposit.delete({ where: { id: deposit.id } });
      await tx.reserveAllocation.delete({ where: { id: allocation.id } });
      await tx.allocationBatch.update({
        where: { id: allocation.batchId },
        data: {
          allocatedAmount: { decrement: deposit.amount },
          unallocatedAmount: { increment: deposit.amount },
        },
      });
    }
  }

  private async undoSinkingFundDeposit(
    tx: Prisma.TransactionClient,
    deposit: {
      id: string;
      sinkingFundId: string;
      amount: Prisma.Decimal;
      createdAt: Date;
    },
  ) {
    const fund = await tx.sinkingFund.findUnique({
      where: { id: deposit.sinkingFundId },
      select: { savedAmount: true, cycleStartedAt: true },
    });
    if (!fund) return;
    if (fund.cycleStartedAt && deposit.createdAt < fund.cycleStartedAt) return;

    await tx.sinkingFundDeposit.delete({ where: { id: deposit.id } });
    // A back-dated bill payment can start the cycle before the deposit, so never take back more
    // than the fund holds.
    const takeBack = Prisma.Decimal.min(
      deposit.amount,
      Prisma.Decimal.max(fund.savedAmount, 0),
    );
    if (takeBack.gt(0))
      await tx.sinkingFund.update({
        where: { id: deposit.sinkingFundId },
        data: { savedAmount: { decrement: takeBack } },
      });
  }

  /** The book's unallocated money: `firstBatchId` first, then the rest, oldest first. */
  private async unallocatedBatches(
    tx: Prisma.TransactionClient,
    bookId: string,
    firstBatchId: string,
  ) {
    const first = await tx.allocationBatch.findUniqueOrThrow({
      where: { id: firstBatchId },
      select: { id: true, unallocatedAmount: true },
    });
    const older = await tx.allocationBatch.findMany({
      where: {
        bookId,
        id: { not: firstBatchId },
        unallocatedAmount: { gt: 0 },
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, unallocatedAmount: true },
    });
    return [first, ...older].map((batch) => ({
      id: batch.id,
      unallocatedAmount: new Prisma.Decimal(batch.unallocatedAmount),
    }));
  }

  async reconcileBook(
    tx: Prisma.TransactionClient,
    bookId: string,
    allocationDate = dayjs().toDate(),
    firstBatchId?: string,
  ) {
    const batches = await tx.allocationBatch.findMany({
      where: { bookId, unallocatedAmount: { gt: 0 } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    });

    // A fund whose bill has ended (its premium is paid up) has nothing left to save for.
    const funds = await tx.sinkingFund.findMany({
      where: {
        bookId,
        OR: [
          { recurringExpenseId: null },
          { recurringExpense: { endedAt: null } },
        ],
      },
      orderBy: { deadline: 'asc' },
      include: {
        recurringExpense: { select: { frequency: true } },
      },
    });

    // The money that started this run pays first, so each arrival is credited with what it
    // paid for (Insights reports it per transfer); older unallocated money covers the rest.
    const availableBatches = batches
      .map((batch) => ({
        id: batch.id,
        unallocatedAmount: new Prisma.Decimal(batch.unallocatedAmount),
      }))
      .sort(
        (a, b) => Number(b.id === firstBatchId) - Number(a.id === firstBatchId),
      );

    for (const fund of funds) {
      const availableAmount = availableBatches.reduce(
        (total, batch) => total.plus(batch.unallocatedAmount),
        new Prisma.Decimal(0),
      );

      if (availableAmount.isZero()) break;

      const current = await tx.sinkingFund.findUnique({
        where: { id: fund.id },
        select: { targetAmount: true, savedAmount: true, name: true },
      });
      if (!current) continue;

      const remainingTarget = Prisma.Decimal.max(
        new Prisma.Decimal(current.targetAmount).minus(current.savedAmount),
        new Prisma.Decimal(0),
      );
      const requirement = await this.calculateSinkingFundRequirement(
        tx,
        { ...fund, savedAmount: current.savedAmount },
        allocationDate,
      );
      const scheduledContribution = requirement.allocationRequired;
      const allocationAmount = Prisma.Decimal.min(
        availableAmount,
        remainingTarget,
        scheduledContribution,
      );

      if (
        allocationAmount.lt(scheduledContribution) &&
        allocationAmount.lt(remainingTarget)
      ) {
        continue;
      }

      if (allocationAmount.isZero()) continue;

      let amountToAllocate = allocationAmount;

      for (const batch of availableBatches) {
        if (amountToAllocate.isZero()) break;
        if (batch.unallocatedAmount.isZero()) continue;

        const contribution = Prisma.Decimal.min(
          batch.unallocatedAmount,
          amountToAllocate,
        );

        const reserve = await tx.reserveAllocation.create({
          data: {
            batchId: batch.id,
            type: 'SINKING_FUND',
            sinkingFundId: fund.id,
            amount: contribution,
            note: `Automatic allocation for ${current.name}`,
          },
        });
        await tx.sinkingFundDeposit.create({
          data: {
            sinkingFundId: fund.id,
            amount: contribution,
            date: allocationDate,
            note: 'Automatic allocation',
            reserveAllocationId: reserve.id,
          },
        });
        await tx.allocationBatch.update({
          where: { id: batch.id },
          data: {
            allocatedAmount: { increment: contribution },
            unallocatedAmount: { decrement: contribution },
          },
        });

        batch.unallocatedAmount = batch.unallocatedAmount.minus(contribution);
        amountToAllocate = amountToAllocate.minus(contribution);
      }

      await tx.sinkingFund.update({
        where: { id: fund.id },
        data: { savedAmount: { increment: allocationAmount } },
      });
    }
  }

  async findAllByBook(userId: string, bookId: string) {
    await assertOwnsBook(this.prisma, userId, bookId);

    return this.prisma.allocationBatch.findMany({
      where: {
        bookId,
      },
      orderBy: {
        date: 'desc',
      },
      include: {
        allocations: {
          include: {
            sinkingFund: {
              select: {
                id: true,
                name: true,
              },
            },
            goal: {
              select: {
                id: true,
                name: true,
              },
            },
            emergencyFund: {
              select: {
                id: true,
                amount: true,
                type: true,
              },
            },
          },
        },
      },
    });
  }

  async findOne(userId: string, id: string) {
    const batch = await this.prisma.allocationBatch.findFirst({
      where: {
        id,
        book: {
          userId,
        },
      },
      include: {
        allocations: {
          include: {
            sinkingFund: {
              select: {
                id: true,
                name: true,
              },
            },
            goal: {
              select: {
                id: true,
                name: true,
              },
            },
            emergencyFund: {
              select: {
                id: true,
                amount: true,
                type: true,
              },
            },
          },
        },
      },
    });

    if (!batch) {
      throw new NotFoundException(`Allocation ${id} not found`);
    }

    return batch;
  }
}

/** Where an automatic repayment goes: a wallet (null = main) and its legacy payment method. */
type RepaymentWallet = {
  walletId: string | null;
  paymentMethodId: string | null;
};
