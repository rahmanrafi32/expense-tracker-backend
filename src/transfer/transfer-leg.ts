import { Prisma, TransactionType } from '@prisma/client';

type Named = { name: string } | null;

/** What a transactions list needs to label a transfer leg ("City Bank → bKash"). */
export type TransferOfLeg = {
  id: string;
  fee: Prisma.Decimal;
  fromBookId: string | null;
  toBookId: string | null;
  deletedFromBookName: string | null;
  deletedToBookName: string | null;
  deletedFromWalletName: string | null;
  deletedToWalletName: string | null;
  fromBook: Named;
  toBook: Named;
  fromPaymentMethod: Named;
  toPaymentMethod: Named;
  fromWallet: Named;
  toWallet: Named;
};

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
    // The other side's wallet name, kept when that side's book was deleted.
    otherPaymentMethodName: incoming
      ? sideWalletName(
          transfer.fromWallet,
          transfer.deletedFromWalletName,
          transfer.fromPaymentMethod,
        )
      : sideWalletName(
          transfer.toWallet,
          transfer.deletedToWalletName,
          transfer.toPaymentMethod,
        ),
    fee: transfer.fee.toFixed(2),
  };
}

/**
 * A transfer side's wallet name: the wallet's own, the name kept when its book was deleted, or
 * (transfers from before that was kept) its payment method's.
 */
export function sideWalletName(
  wallet: { name: string } | null,
  keptName: string | null,
  method: { name: string } | null,
): string {
  return wallet?.name ?? keptName ?? method?.name ?? '';
}
