import { Module } from '@nestjs/common';
import { AllocationModule } from '../allocation/allocation.module';
import { BalanceModule } from '../balance/balance.module';
import { RecurringExpenseModule } from '../recurring-expense/recurring-expense.module';
import { TransferModule } from '../transfer/transfer.module';
import { PremiumsController } from './premiums.controller';
import { PremiumsService } from './premiums.service';

@Module({
  imports: [
    BalanceModule,
    AllocationModule,
    TransferModule,
    RecurringExpenseModule,
  ],
  controllers: [PremiumsController],
  providers: [PremiumsService],
})
export class PremiumsModule {}
