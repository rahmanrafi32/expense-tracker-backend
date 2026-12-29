import { Module } from '@nestjs/common';
import { AllocationModule } from '../allocation/allocation.module';
import { BalanceModule } from '../balance/balance.module';
import { DpsController } from './dps.controller';
import { DpsService } from './dps.service';

@Module({
  imports: [BalanceModule, AllocationModule],
  controllers: [DpsController],
  providers: [DpsService],
  // The book's combined summaries (`GET /books/:id/summaries`) include the DPS one.
  exports: [DpsService],
})
export class DpsModule {}
