import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../common';
import { CronGuard } from './cron.guard';
import { NotificationService } from '../notification/notification.service';

/** Authenticated by CRON_SECRET (CronGuard), not by a user's JWT. */
@Public()
@ApiExcludeController()
@Controller('cron')
@UseGuards(CronGuard)
export class CronController {
  constructor(private readonly notificationService: NotificationService) {}

  @Get('daily')
  daily() {
    return this.notificationService.processDailyNotifications();
  }
}
