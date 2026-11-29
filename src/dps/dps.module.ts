import { Module } from '@nestjs/common';
import { AllocationModule } from '../allocation/allocation.module';
import { BalanceService } from '../balance/balance.service';
import { DpsController } from './dps.controller';
import { DpsService } from './dps.service';

@Module({
  imports: [AllocationModule],
  controllers: [DpsController],
  providers: [DpsService, BalanceService],
})
export class DpsModule {}
