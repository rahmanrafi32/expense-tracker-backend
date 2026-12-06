import { Module } from '@nestjs/common';
import { TransactionService } from './transaction.service';
import { TransactionController } from './transaction.controller';
import { BalanceModule } from '../balance/balance.module';
import { AllocationModule } from '../allocation/allocation.module';

@Module({
  imports: [BalanceModule, AllocationModule],
  controllers: [TransactionController],
  providers: [TransactionService],
})
export class TransactionModule {}
