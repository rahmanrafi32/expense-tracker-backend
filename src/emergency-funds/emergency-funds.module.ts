import { Module } from '@nestjs/common';
import { EmergencyService } from './emergency-funds.service';
import { EmergencyController } from './emergency-funds.controller';
import { BalanceModule } from '../balance/balance.module';
import { TransferModule } from '../transfer/transfer.module';

@Module({
  imports: [BalanceModule, TransferModule],
  controllers: [EmergencyController],
  providers: [EmergencyService],
  // The book's combined summaries (`GET /books/:id/summaries`) include the emergency one.
  exports: [EmergencyService],
})
export class EmergencyFundsModule {}
