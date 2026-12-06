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
  CloseDpsDto,
  CreateDpsDto,
  DpsBookQueryDto,
  DpsInstallmentDto,
  DpsQueryDto,
  UpdateDpsDto,
} from './dto/dps.dto';
import { DpsService } from './dps.service';
import { CurrentUserId } from '../common';

@ApiTags('DPS')
@ApiCookieAuth()
@Controller('dps')
export class DpsController {
  constructor(private readonly dps: DpsService) {}

  @Post()
  @ApiOperation({ summary: 'Start tracking a DPS (no cash moves)' })
  create(@CurrentUserId() userId: string, @Body() dto: CreateDpsDto) {
    return this.dps.create(userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List DPS accounts of a book with progress' })
  list(@CurrentUserId() userId: string, @Query() dto: DpsQueryDto) {
    return this.dps.findAll(userId, dto);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Get active DPS totals and the next installment due',
  })
  summary(@CurrentUserId() userId: string, @Query() dto: DpsBookQueryDto) {
    return this.dps.summary(userId, dto.bookId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a DPS with its installment history' })
  findOne(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dps.findOne(userId, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Edit a DPS; the schedule is editable only before any installment',
  })
  update(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDpsDto,
  ) {
    return this.dps.update(userId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a DPS and reverse its installment and payout transactions',
  })
  remove(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dps.remove(userId, id);
  }

  @Post(':id/installments')
  @ApiOperation({ summary: 'Record the next installment and post its expense' })
  pay(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DpsInstallmentDto,
  ) {
    return this.dps.payInstallment(userId, id, dto);
  }

  @Delete(':id/installments/:installmentId')
  @ApiOperation({ summary: 'Reverse the latest installment' })
  reverse(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('installmentId', ParseUUIDPipe) installmentId: string,
  ) {
    return this.dps.reverseInstallment(userId, id, installmentId);
  }

  @Post(':id/close')
  @ApiOperation({
    summary: 'Close a DPS (matured or encashed) and post its payout',
  })
  close(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseDpsDto,
  ) {
    return this.dps.close(userId, id, dto);
  }

  @Delete(':id/close')
  @ApiOperation({ summary: 'Reopen a closed DPS and reverse its payout' })
  reopen(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dps.reopen(userId, id);
  }
}
