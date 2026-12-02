import { Module } from '@nestjs/common';
import { BalanceService } from '../balance/balance.service';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  controllers: [WalletController],
  providers: [WalletService, BalanceService],
  exports: [WalletService],
})
export class WalletModule {}
