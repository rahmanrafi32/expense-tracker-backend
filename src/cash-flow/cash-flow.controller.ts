import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiCookieAuth, ApiOperation } from '@nestjs/swagger';

import { CashFlowService } from './cash-flow.service';
import {
  GetCashFlowDto,
  GetCashFlowMonthsDto,
} from './dto/cash-flow-query.dto';
import { CurrentUserId } from '../common';

@Controller('cash-flow')
@ApiTags('Cash Flow')
@ApiCookieAuth()
export class CashFlowController {
  constructor(private readonly cashFlowService: CashFlowService) {}

  @Get()
  @ApiOperation({ summary: 'Get projected cash flow timeline for a book' })
  getTimeline(@CurrentUserId() userId: string, @Query() dto: GetCashFlowDto) {
    return this.cashFlowService.getTimeline(userId, dto);
  }

  @Get('monthly')
  @ApiOperation({
    summary:
      'Projected income, spending, bills, savings and end balance for the rest of this month and each of the next months of a book',
  })
  getMonths(
    @CurrentUserId() userId: string,
    @Query() dto: GetCashFlowMonthsDto,
  ) {
    return this.cashFlowService.getMonths(userId, dto);
  }
}
