import {
  type ExpenseFrequency,
  type ExpenseStatus,
  type Prisma,
} from '@prisma/client';

export interface RecurringExpenseDisplayInput {
  amount: Prisma.Decimal;
  frequency: ExpenseFrequency;
  nextDueDate: Date;
  status: ExpenseStatus;
  /** Set once the bill stopped being due (its premium is paid up or paid out). */
  endedAt?: Date | null;
  /** The premium it pays: it is overdue only after the premium's grace period. */
  premium?: { graceDays: number } | null;
  sinkingFund?: {
    targetAmount: Prisma.Decimal;
    savedAmount: Prisma.Decimal;
  } | null;
}
