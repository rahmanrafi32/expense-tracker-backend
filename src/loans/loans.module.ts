import { Module } from '@nestjs/common';
import { AllocationModule } from '../allocation/allocation.module';
import { BalanceModule } from '../balance/balance.module';
import { LoansController } from './loans.controller';
import { LoansService } from './loans.service';

@Module({
  imports: [BalanceModule, AllocationModule],
  controllers: [LoansController],
  providers: [LoansService],
})
export class LoansModule {}
