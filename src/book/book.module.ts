import { Module } from '@nestjs/common';
import { BookService } from './book.service';
import { BookController } from './book.controller';
import { BookSummariesService } from './book-summaries.service';
import { BalanceModule } from '../balance/balance.module';
import { DpsModule } from '../dps/dps.module';
import { EmergencyFundsModule } from '../emergency-funds/emergency-funds.module';
import { RecurringExpenseModule } from '../recurring-expense/recurring-expense.module';

@Module({
  imports: [
    BalanceModule,
    DpsModule,
    EmergencyFundsModule,
    RecurringExpenseModule,
  ],
  controllers: [BookController],
  providers: [BookService, BookSummariesService],
})
export class BookModule {}
