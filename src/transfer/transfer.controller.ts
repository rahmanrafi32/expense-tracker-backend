import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CreateTransferDto } from './dto/create-transfer.dto';
import { TransferService } from './transfer.service';
import { CurrentUserId } from '../common';

@ApiTags('Transfers')
@ApiCookieAuth()
@Controller('transfers')
export class TransferController {
  constructor(private readonly transfers: TransferService) {}

  @Post()
  @ApiOperation({
    summary:
      'Move your own money between two wallets, in one book or across two books. Neither income nor spending',
  })
  create(@CurrentUserId() userId: string, @Body() dto: CreateTransferDto) {
    return this.transfers.create(userId, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'One transfer: both sides (book and wallet names), amount, fee, date and remark',
  })
  findOne(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.transfers.findOne(userId, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Delete a transfer with its fee, undo any allocation it made, and recalculate both books. 404 means it is already gone',
  })
  async remove(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.transfers.remove(userId, id);
  }
}
