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
  Request,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthenticatedRequest } from '../common';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { TransferService } from './transfer.service';

@ApiTags('Transfers')
@ApiCookieAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('transfers')
export class TransferController {
  constructor(private readonly transfers: TransferService) {}

  @Post()
  @ApiOperation({
    summary:
      'Move your own money between two wallets, in one book or across two books. Neither income nor spending',
  })
  create(@Request() req: AuthenticatedRequest, @Body() dto: CreateTransferDto) {
    return this.transfers.create(req.user.userId, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'One transfer: both sides (book and wallet names), amount, fee, date and remark',
  })
  findOne(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.transfers.findOne(req.user.userId, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Delete a transfer with its fee, undo any allocation it made, and recalculate both books. 404 means it is already gone',
  })
  async remove(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.transfers.remove(req.user.userId, id);
  }
}
