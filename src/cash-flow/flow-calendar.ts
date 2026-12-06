import { Prisma } from '@prisma/client';
import { Dayjs } from 'dayjs';

/** What kind of money a projected movement is. */
export type FlowKind = 'income' | 'spending' | 'bills' | 'toSavings' | 'other';

/** Signed amounts by kind: positive comes into the book, negative goes out. */
export type Flows = Record<FlowKind, Prisma.Decimal>;

export function emptyFlows(): Flows {
  const zero = new Prisma.Decimal(0);
  return {
    income: zero,
    spending: zero,
    bills: zero,
    toSavings: zero,
    other: zero,
  };
}

/** Projected movements of money, by day and kind. */
export class FlowCalendar {
  private readonly days = new Map<string, Flows>();

  /** Adds a signed amount on a day. */
  add(date: Dayjs, kind: FlowKind, amount: Prisma.Decimal): void {
    const key = date.format('YYYY-MM-DD');
    const flows = this.days.get(key) ?? emptyFlows();
    flows[kind] = flows[kind].plus(amount);
    this.days.set(key, flows);
  }

  /** A copy of a day's amounts by kind (zero for none). */
  flowsOn(date: Dayjs): Flows {
    return { ...(this.days.get(date.format('YYYY-MM-DD')) ?? emptyFlows()) };
  }

  /** The net amount of a day. */
  netOn(date: Dayjs): Prisma.Decimal {
    const flows = this.days.get(date.format('YYYY-MM-DD'));
    if (!flows) return new Prisma.Decimal(0);
    return Object.values(flows).reduce(
      (sum, amount) => sum.plus(amount),
      new Prisma.Decimal(0),
    );
  }
}
