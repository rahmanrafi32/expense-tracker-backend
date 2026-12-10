/**
 * How the money of an emergency entry moved. `CASH`: spent from, or received into, the book's
 * wallet from outside the user's books (an expense or income row). `TRANSFER`: moved to or from a
 * wallet in another of the user's books (a transfer, never income or spending).
 */
export enum EmergencyEntryKind {
  CASH = 'CASH',
  TRANSFER = 'TRANSFER',
}
