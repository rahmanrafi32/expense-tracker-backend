import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CreateLoanDto,
  LoanBookQueryDto,
  LoanPaymentDto,
  LoanQueryDto,
  UpdateLoanDto,
} from './dto/loan.dto';
import { LoansService } from './loans.service';
import { CurrentUserId } from '../common';

@ApiTags('Loans')
@ApiCookieAuth()
@Controller('loans')
export class LoansController {
  constructor(private readonly loans: LoansService) {}

  @Post()
  @ApiOperation({ summary: 'Create a loan and post its cash movement' })
  create(@CurrentUserId() userId: string, @Body() dto: CreateLoanDto) {
    return this.loans.create(userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List loans for a book' })
  list(@CurrentUserId() userId: string, @Query() dto: LoanQueryDto) {
    return this.loans.findAll(userId, dto);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Get outstanding and overdue loan totals' })
  summary(@CurrentUserId() userId: string, @Query() dto: LoanBookQueryDto) {
    return this.loans.summary(userId, dto.bookId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a loan with repayment history' })
  findOne(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.loans.findOne(userId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit loan contact, notes, or payoff date' })
  update(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLoanDto,
  ) {
    return this.loans.update(userId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a mistaken loan without repayments' })
  remove(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.loans.remove(userId, id);
  }

  @Post(':id/repayments')
  @ApiOperation({ summary: 'Record a loan repayment' })
  repay(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LoanPaymentDto,
  ) {
    return this.loans.repay(userId, id, dto);
  }

  @Delete(':id/repayments/:repaymentId')
  @ApiOperation({ summary: 'Reverse a mistaken repayment' })
  reverse(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('repaymentId', ParseUUIDPipe) repaymentId: string,
  ) {
    return this.loans.removeRepayment(userId, id, repaymentId);
  }
}
