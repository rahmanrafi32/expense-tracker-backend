import { WalletKind } from '@prisma/client';

/** One wallet of a book, as the API returns it. Amounts are strings with 2 decimals. */
export type WalletView = {
  id: string;
  /** The payment method an older wallet was added as; null for wallets added by name. */
  paymentMethodId: string | null;
  name: string;
  kind: WalletKind;
  balance: string;
  isMain: boolean;
  isDefault: boolean;
  sortOrder: number;
  /** When a non-main wallet started; null for the main wallet. */
  startsAt: Date | null;
  /** The money a non-main wallet brought into the book; null for the main wallet. */
  openingBalance: string | null;
  archived: boolean;
  /** Whether anything besides its opening balance was recorded in the wallet. */
  hasActivity: boolean;
};

export type WalletList = {
  wallets: WalletView[];
  /** The book's balance: the sum of every wallet, archived ones included. */
  total: string;
};
