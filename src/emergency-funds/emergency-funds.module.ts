import { Module } from '@nestjs/common';
import { EmergencyService } from './emergency-funds.service';
import { EmergencyController } from './emergency-funds.controller';
import { BalanceModule } from '../balance/balance.module';

@Module({
  imports: [BalanceModule],
  controllers: [EmergencyController],
  providers: [EmergencyService],
})
export class EmergencyFundsModule {}
