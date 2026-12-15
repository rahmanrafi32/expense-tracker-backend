import { BadRequestException } from '@nestjs/common';
import { PremiumPaymentSource, PremiumStatus, Prisma } from '@prisma/client';

/**
 * The one write path for premium payments. Marking a recurring bill paid and paying a premium
 * both end here, inside the database transaction that posts the cash row, so a premium's
 * payments always match the money that actually moved. These are plain functions, not a
 * service, so `RecurringExpenseService` can use them without depending on the premiums module.
 */

/** What a payment needs to know about its premium. */
export type PayablePremium = {
  id: string;
  name: string;
  status: PremiumStatus;
  totalPremiums: number;
  openingPaidCount: number;
  recurringExpenseId: string | null;
  recordedCount: number;
};

const PAYABLE_SELECT = {
  id: true,
  name: true,
  status: true,
  totalPremiums: true,
  openingPaidCount: true,
  recurringExpenseId: true,
  _count: { select: { payments: true } },
} satisfies Prisma.PremiumSelect;

type PayableRow = Prisma.PremiumGetPayload<{ select: typeof PAYABLE_SELECT }>;

const payable = ({ _count, ...premium }: PayableRow): PayablePremium => ({
  ...premium,
  recordedCount: _count.payments,
});

/** Throws unless the premium can take another payment: it is active and not paid up. */
export function assertTakesPayment(premium: PayablePremium): void {
  if (premium.status !== PremiumStatus.ACTIVE)
    throw new BadRequestException(
      `${premium.name} has already paid out. Reopen it to record a premium`,
    );
  if (premium.openingPaidCount + premium.recordedCount >= premium.totalPremiums)
    throw new BadRequestException(
      `Every premium of ${premium.name} is already paid`,
    );
}

/**
 * The premium a bill pays, checked to take another payment, or null for an ordinary bill. Call it
 * after taking the book's lock, so two payments can't both take the last premium.
 */
export async function premiumForBill(
  tx: Prisma.TransactionClient,
  recurringExpenseId: string,
): Promise<PayablePremium | null> {
  const found = await tx.premium.findUnique({
    where: { recurringExpenseId },
    select: PAYABLE_SELECT,
  });
  if (!found) return null;
  const premium = payable(found);
  assertTakesPayment(premium);
  return premium;
}

/** Loads a premium for a payment (see `premiumForBill`). */
export async function payablePremium(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<PayablePremium> {
  const premium = payable(
    await tx.premium.findUniqueOrThrow({
      where: { id },
      select: PAYABLE_SELECT,
    }),
  );
  assertTakesPayment(premium);
  return premium;
}

/** The state a payment changes, kept so reversing it can put it back. */
export type PaymentSnapshot = {
  previousDueDate?: Date | null;
  previousCycleStartedAt?: Date | null;
  fundReleased?: Prisma.Decimal | null;
};

/**
 * Records one premium paid by `transactionId` (an EXPENSE row or a TRANSFER_OUT leg). The last
 * premium ends the linked bill, so it is no longer due, projected or reminded of.
 */
export async function recordPremiumPayment(
  tx: Prisma.TransactionClient,
  premium: PayablePremium,
  payment: {
    transactionId: string;
    amount: Prisma.Decimal;
    date: Date;
  } & PaymentSnapshot,
): Promise<void> {
  await tx.premiumPayment.create({
    data: {
      premiumId: premium.id,
      source: PremiumPaymentSource.RECORDED,
      transactionId: payment.transactionId,
      amount: payment.amount,
      date: payment.date,
      previousDueDate: payment.previousDueDate ?? null,
      previousCycleStartedAt: payment.previousCycleStartedAt ?? null,
      fundReleased: payment.fundReleased ?? null,
    },
  });
  const paidCount = premium.openingPaidCount + premium.recordedCount + 1;
  if (paidCount >= premium.totalPremiums && premium.recurringExpenseId)
    await tx.reccuringExpenses.update({
      where: { id: premium.recurringExpenseId },
      data: { endedAt: new Date() },
    });
}
