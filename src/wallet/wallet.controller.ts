import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthenticatedRequest } from '../common';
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
}
