import { Module } from '@nestjs/common';
import { NotificationModule } from '../notification/notification.module';
import { CronController } from './cron.controller';
import { CronGuard } from './cron.guard';

@Module({
  imports: [NotificationModule],
  controllers: [CronController],
  providers: [CronGuard],
})
export class CronModule {}
