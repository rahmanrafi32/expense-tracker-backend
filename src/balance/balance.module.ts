import { Module } from '@nestjs/common';
import { BalanceService } from './balance.service';

/** One shared BalanceService instance for every module that moves a book's cash. */
@Module({
  providers: [BalanceService],
  exports: [BalanceService],
})
export class BalanceModule {}
