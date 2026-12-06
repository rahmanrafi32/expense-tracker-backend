import {
  Controller,
  Get,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';

import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InsightsService } from './insights.service';
import { MonthlyInsightDto, YearlyInsightDto } from './dto/insights.dto';
import { CurrentUserId } from '../common';

@Controller('insights')
@ApiTags('Insights')
@ApiCookieAuth()
export class InsightsController {
  constructor(private readonly insightsService: InsightsService) {}

  @Get('monthly-dashboard')
  @UsePipes(new ValidationPipe({ transform: true }))
  @ApiOperation({
    summary:
      'Get monthly financial dashboard insights with carryover-aware cash availability',
  })
  async getMonthlyDashboard(
    @CurrentUserId() userId: string,
    @Query() dto: MonthlyInsightDto,
  ) {
    const [
      overview,
      categoryBreakdown,
      fixedVsVariable,
      paymentMethods,
      topTransactions,
    ] = await Promise.all([
      this.insightsService.getMonthlyOverview(userId, dto),
      this.insightsService.getCategoryBreakdown(userId, dto),
      this.insightsService.getFixedVsVariable(userId, dto),
      this.insightsService.getPaymentMethodBreakdown(userId, dto),
      this.insightsService.getTopTransactions(userId, dto),
    ]);

    return {
      overview,
      categoryBreakdown,
      fixedVsVariable,
      paymentMethods,
      topTransactions,
    };
  }

  @Get('yearly-trend')
  @UsePipes(new ValidationPipe({ transform: true }))
  async getYearlyTrend(
    @CurrentUserId() userId: string,
    @Query() dto: YearlyInsightDto,
  ) {
    return this.insightsService.getYearlyTrend(userId, dto);
  }
}
