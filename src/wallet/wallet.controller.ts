import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CreateWalletDto } from './dto/create-wallet.dto';
import { UpdateWalletDto } from './dto/update-wallet.dto';
import { WalletQueryDto } from './dto/wallet-query.dto';
import { WalletService } from './wallet.service';
import { CurrentUserId } from '../common';

@ApiTags('Wallets')
@ApiCookieAuth()
@Controller('wallets')
export class WalletController {
  constructor(private readonly wallets: WalletService) {}

  @Get()
  @ApiOperation({ summary: "List a book's wallets with their balances" })
  list(@CurrentUserId() userId: string, @Query() query: WalletQueryDto) {
    return this.wallets.findAll(userId, query);
  }

  @Post()
  @ApiOperation({
    summary:
      "Add a payment method to a book as a wallet. The book's first wallet becomes its main wallet",
  })
  create(@CurrentUserId() userId: string, @Body() dto: CreateWalletDto) {
    return this.wallets.create(userId, dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      "Change a wallet's default, order, archived state or opening balance",
  })
  update(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWalletDto,
  ) {
    return this.wallets.update(userId, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Delete a wallet that has nothing but its opening balance, or the last (main) wallet of a book',
  })
  async remove(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.wallets.remove(userId, id);
  }
}
