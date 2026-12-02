/**
 * The types a person records directly through the transaction endpoints. Transfers and wallet
 * opening balances are also transaction rows, but only the transfer and wallet endpoints create
 * them, so the create and update DTOs accept just these two.
 */
export enum TransactionType {
  INCOME = 'INCOME',
  EXPENSE = 'EXPENSE',
}
