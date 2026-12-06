import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  Delete,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiCookieAuth, ApiOperation } from '@nestjs/swagger';

import { SinkingFundService } from './sinking-funds.service';
import { CreateSinkingFundDto } from './dto/create-sinking-fund.dto';
import { UpdateSinkingFundDto } from './dto/update-sinking-fund.dto';
import { CreateSinkingFundDepositDto } from './dto/create-sinking-fund-deposit.dto';
import { CurrentUserId } from '../common';

@Controller('sinking-funds')
@ApiTags('Sinking Funds')
@ApiCookieAuth()
export class SinkingFundController {
  constructor(private readonly sinkingFundService: SinkingFundService) {}

  @Post()
  @ApiOperation({ summary: 'Create a sinking fund' })
  create(@CurrentUserId() userId: string, @Body() dto: CreateSinkingFundDto) {
    return this.sinkingFundService.create(userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Get all sinking funds for a book' })
  findAll(@CurrentUserId() userId: string, @Query('bookId') bookId: string) {
    return this.sinkingFundService.findAllByBook(userId, bookId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a sinking fund by id' })
  findOne(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.sinkingFundService.findOne(userId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a sinking fund' })
  update(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSinkingFundDto,
  ) {
    return this.sinkingFundService.update(userId, id, dto);
  }

  @Post(':id/deposits')
  @ApiOperation({ summary: 'Add a deposit to a sinking fund' })
  addDeposit(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Body() dto: CreateSinkingFundDepositDto,
  ) {
    return this.sinkingFundService.addDeposit(userId, id, dto);
  }

  @Delete('deposits/:depositId')
  @ApiOperation({ summary: 'Remove a deposit from a sinking fund' })
  removeDeposit(
    @CurrentUserId() userId: string,
    @Param('depositId') depositId: string,
  ) {
    return this.sinkingFundService.removeDeposit(userId, depositId);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a sinking fund' })
  remove(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.sinkingFundService.remove(userId, id);
  }
}
