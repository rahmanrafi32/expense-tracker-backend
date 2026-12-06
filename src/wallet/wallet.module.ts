import { Module } from '@nestjs/common';
import { BalanceModule } from '../balance/balance.module';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [BalanceModule],
  controllers: [WalletController],
  providers: [WalletService],
})
export class WalletModule {}
