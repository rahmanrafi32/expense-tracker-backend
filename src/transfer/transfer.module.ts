import { Module } from '@nestjs/common';
import { AllocationModule } from '../allocation/allocation.module';
import { BalanceService } from '../balance/balance.service';
import { TransferController } from './transfer.controller';
import { TransferService } from './transfer.service';

@Module({
  imports: [AllocationModule],
  controllers: [TransferController],
  providers: [TransferService, BalanceService],
  exports: [TransferService],
})
export class TransferModule {}
