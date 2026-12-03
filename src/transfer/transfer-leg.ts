import { Prisma, TransactionType } from '@prisma/client';

/** What a transactions list needs to label a transfer leg ("City Bank → bKash"). */
export const transferLegSelect = {
  id: true,
  fee: true,
  fromBookId: true,
  toBookId: true,
  deletedFromBookName: true,
  deletedToBookName: true,
  fromBook: { select: { name: true } },
  toBook: { select: { name: true } },
  fromPaymentMethod: { select: { name: true } },
  toPaymentMethod: { select: { name: true } },
  fromWallet: { select: { name: true } },
  toWallet: { select: { name: true } },
} satisfies Prisma.TransferSelect;

type TransferOfLeg = Prisma.TransferGetPayload<{
  select: typeof transferLegSelect;
}>;

/** A transfer leg's link to its transfer, seen from the leg: where the money went or came from. */
export type TransferLegView = {
  id: string;
  direction: 'IN' | 'OUT';
  otherBookId: string | null;
  otherBookName: string;
  otherPaymentMethodName: string;
  fee: string;
};

export function toTransferLeg(
  transfer: TransferOfLeg,
  legType: TransactionType,
): TransferLegView {
  const incoming = legType === TransactionType.TRANSFER_IN;
  return {
    id: transfer.id,
    direction: incoming ? 'IN' : 'OUT',
    otherBookId: incoming ? transfer.fromBookId : transfer.toBookId,
    otherBookName: incoming
      ? (transfer.fromBook?.name ?? transfer.deletedFromBookName ?? '')
      : (transfer.toBook?.name ?? transfer.deletedToBookName ?? ''),
    // The other side's wallet name; its method's once that side's book was deleted.
    otherPaymentMethodName: incoming
      ? (transfer.fromWallet?.name ?? transfer.fromPaymentMethod.name)
      : (transfer.toWallet?.name ?? transfer.toPaymentMethod.name),
    fee: transfer.fee.toFixed(2),
  };
}
