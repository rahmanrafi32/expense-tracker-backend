import { EmergencyFundType } from '@prisma/client';

/** One side of a transfer: a wallet in a book. */
export type TransferSide = {
  /** Null after this side's book was deleted. */
  bookId: string | null;
  bookName: string;
  /** The side's wallet; null once its book was deleted. */
  walletId: string | null;
  /** Deprecated: the wallet's payment method, for apps from before wallet ids. */
  paymentMethodId: string | null;
  walletName: string;
};

/** A transfer as the API returns it. Amounts are decimal strings. */
export type TransferDetail = {
  id: string;
  from: TransferSide;
  to: TransferSide;
  amount: string;
  fee: string;
  date: Date;
  remark: string | null;
  createdAt: Date;
  /**
   * The emergency-fund entry this transfer recorded, or null: a withdrawal (money taken out of
   * a savings book) or a repayment (money put back). Deleting the transfer deletes it too.
   */
  emergency: TransferEmergency | null;
  /**
   * The premium this transfer paid (a premium's `TRANSFER` bill), or null. It can't be deleted
   * here: the payment is reversed from the premium.
   */
  premium: { id: string; name: string } | null;
};

export type TransferEmergency = {
  id: string;
  type: EmergencyFundType;
  /** Decimal string. A repayment can be less than the transfer when less was owed. */
  amount: string;
};
