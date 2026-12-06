import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiCookieAuth, ApiOperation } from '@nestjs/swagger';

import { SpendingTrendsService } from './spending-trends.service';
import { GetSpendingTrendDto } from './dto/spending-trend.dto';
import { CurrentUserId } from '../common';

@Controller('spending-trends')
@ApiTags('Spending Trends')
@ApiCookieAuth()
export class SpendingTrendsController {
  constructor(private readonly spendingTrendsService: SpendingTrendsService) {}

  @Get()
  @ApiOperation({
    summary: 'Get three-month ordinary spending and income trend analysis',
  })
  findAll(@CurrentUserId() userId: string, @Query() dto: GetSpendingTrendDto) {
    return this.spendingTrendsService.getSpendingTrend(
      userId,
      dto.bookId,
      dto.months,
    );
  }
}
