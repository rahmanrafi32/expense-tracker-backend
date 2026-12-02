import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthenticatedRequest } from '../common';
import { CreateWalletDto } from './dto/create-wallet.dto';
import { UpdateWalletDto } from './dto/update-wallet.dto';
import { WalletQueryDto } from './dto/wallet-query.dto';
import { WalletService } from './wallet.service';

@ApiTags('Wallets')
@ApiCookieAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('wallets')
export class WalletController {
  constructor(private readonly wallets: WalletService) {}

  @Get()
  @ApiOperation({ summary: "List a book's wallets with their balances" })
  list(@Request() req: AuthenticatedRequest, @Query() query: WalletQueryDto) {
    return this.wallets.findAll(req.user.userId, query);
  }

  @Post()
  @ApiOperation({
    summary:
      "Add a payment method to a book as a wallet. The book's first wallet becomes its main wallet",
  })
  create(@Request() req: AuthenticatedRequest, @Body() dto: CreateWalletDto) {
    return this.wallets.create(req.user.userId, dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      "Change a wallet's default, order, archived state or opening balance",
  })
  update(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWalletDto,
  ) {
    return this.wallets.update(req.user.userId, id, dto);
  }
}
