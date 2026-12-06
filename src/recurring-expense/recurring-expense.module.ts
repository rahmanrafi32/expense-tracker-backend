import { Module } from '@nestjs/common';
import { RecurringExpenseService } from './recurring-expense.service';
import { RecurringExpenseController } from './recurring-expense.controller';
import { BalanceModule } from '../balance/balance.module';
import { AllocationModule } from '../allocation/allocation.module';
import { TransferModule } from '../transfer/transfer.module';

@Module({
  imports: [BalanceModule, AllocationModule, TransferModule],
  controllers: [RecurringExpenseController],
  providers: [RecurringExpenseService],
})
export class RecurringExpenseModule {}
