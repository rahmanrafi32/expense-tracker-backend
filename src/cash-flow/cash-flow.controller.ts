import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import { CashFlowService } from './cash-flow.service';
import {
  GetCashFlowDto,
  GetCashFlowMonthsDto,
} from './dto/cash-flow-query.dto';
import { type AuthenticatedRequest } from '../common';

@Controller('cash-flow')
@ApiTags('Cash Flow')
@ApiBearerAuth('jwt')
@UseGuards(AuthGuard('jwt'))
export class CashFlowController {
  constructor(private readonly cashFlowService: CashFlowService) {}

  @Get()
  @ApiOperation({ summary: 'Get projected cash flow timeline for a book' })
  getTimeline(@Req() req: AuthenticatedRequest, @Query() dto: GetCashFlowDto) {
    return this.cashFlowService.getTimeline(req.user.userId, dto);
  }

  @Get('monthly')
  @ApiOperation({
    summary:
      'Projected income, spending, bills, savings and end balance for the rest of this month and each of the next months of a book',
  })
  getMonths(
    @Req() req: AuthenticatedRequest,
    @Query() dto: GetCashFlowMonthsDto,
  ) {
    return this.cashFlowService.getMonths(req.user.userId, dto);
  }
}
