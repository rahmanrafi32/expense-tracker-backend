import { Module } from '@nestjs/common';
import { EmailNotificationModule } from '../email-notification/email-notification.module';
import { NotificationService } from './notification.service';

@Module({
  imports: [EmailNotificationModule],
  providers: [NotificationService],
  exports: [NotificationService],
})
export class NotificationModule {}
