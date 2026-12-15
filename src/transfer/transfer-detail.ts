import { Prisma, ReserveAllocationType } from '@prisma/client';
import { sideWalletName } from './transfer-leg';
import { TransferDetail, TransferEmergency } from './transfer.types';

const emergencySelect = {
  id: true,
  type: true,
  amount: true,
} satisfies Prisma.EmergencyFundSelect;

/** What `toTransferDetail` needs. */
export const transferDetailInclude = {
  fromBook: { select: { name: true } },
  toBook: { select: { name: true } },
  fromPaymentMethod: { select: { name: true } },
  toPaymentMethod: { select: { name: true } },
  fromWallet: { select: { name: true } },
  toWallet: { select: { name: true } },
  // The emergency entry the transfer recorded: a withdrawal is linked to its outgoing leg, a
  // repayment was made by the allocation of its incoming leg.
  legs: {
    select: {
      emergencyFund: { select: emergencySelect },
      // The premium a transfer bill paid with it; the outgoing leg is the payment.
      premiumPayment: {
        select: { premium: { select: { id: true, name: true } } },
      },
      allocationBatch: {
        select: {
          allocations: {
            where: { type: ReserveAllocationType.EMERGENCY_REPAYMENT },
            select: { emergencyFund: { select: emergencySelect } },
          },
        },
      },
    },
  },
} satisfies Prisma.TransferInclude;

export type TransferWithNames = Prisma.TransferGetPayload<{
  include: typeof transferDetailInclude;
}>;

export function toTransferDetail(transfer: TransferWithNames): TransferDetail {
  return {
    id: transfer.id,
    from: {
      bookId: transfer.fromBookId,
      bookName: transfer.fromBook?.name ?? transfer.deletedFromBookName ?? '',
      walletId: transfer.fromWalletId,
      paymentMethodId: transfer.fromPaymentMethodId,
      walletName: sideWalletName(
        transfer.fromWallet,
        transfer.deletedFromWalletName,
        transfer.fromPaymentMethod,
      ),
    },
    to: {
      bookId: transfer.toBookId,
      bookName: transfer.toBook?.name ?? transfer.deletedToBookName ?? '',
      walletId: transfer.toWalletId,
      paymentMethodId: transfer.toPaymentMethodId,
      walletName: sideWalletName(
        transfer.toWallet,
        transfer.deletedToWalletName,
        transfer.toPaymentMethod,
      ),
    },
    amount: transfer.amount.toFixed(2),
    fee: transfer.fee.toFixed(2),
    date: transfer.date,
    remark: transfer.remark,
    createdAt: transfer.createdAt,
    emergency: transferEmergency(transfer),
    premium:
      transfer.legs.find((leg) => leg.premiumPayment)?.premiumPayment
        ?.premium ?? null,
  };
}

function transferEmergency(
  transfer: TransferWithNames,
): TransferEmergency | null {
  const entry = transfer.legs
    .flatMap((leg) => [
      leg.emergencyFund,
      ...(leg.allocationBatch?.allocations ?? []).map(
        (allocation) => allocation.emergencyFund,
      ),
    ])
    .find((found) => !!found);
  return entry
    ? { id: entry.id, type: entry.type, amount: entry.amount.toFixed(2) }
    : null;
}
