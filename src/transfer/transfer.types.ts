/** One side of a transfer: a wallet in a book. */
export type TransferSide = {
  /** Null after this side's book was deleted. */
  bookId: string | null;
  bookName: string;
  paymentMethodId: string;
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
};
