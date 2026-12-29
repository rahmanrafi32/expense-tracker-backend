import { Injectable } from '@nestjs/common';
import { DpsService } from '../dps/dps.service';
import { EmergencyService } from '../emergency-funds/emergency-funds.service';
import { RecurringExpenseService } from '../recurring-expense/recurring-expense.service';
import type { BookSummaryName } from './dto/book-summaries-query.dto';

/** A book's summaries in one request, for the alerts the app shows when a book opens. */
@Injectable()
export class BookSummariesService {
  constructor(
    private readonly recurring: RecurringExpenseService,
    private readonly dps: DpsService,
    private readonly emergency: EmergencyService,
  ) {}

  /** Each summary is what its own endpoint returns, and checks that the user owns the book. */
  async find(userId: string, bookId: string, include: BookSummaryName[]) {
    const load: Record<BookSummaryName, () => Promise<unknown>> = {
      recurring: () => this.recurring.getSummary(userId, bookId),
      dps: () => this.dps.summary(userId, bookId),
      emergency: () => this.emergency.getSummary(userId, bookId),
    };
    const summaries = await Promise.all(
      include.map(async (name) => [name, await load[name]()] as const),
    );
    return Object.fromEntries(summaries) as Partial<
      Record<BookSummaryName, unknown>
    >;
  }
}
