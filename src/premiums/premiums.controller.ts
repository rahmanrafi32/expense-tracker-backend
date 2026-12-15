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
  ClosePremiumDto,
  CreatePremiumDto,
  PayPremiumDto,
  PremiumBookQueryDto,
  PremiumQueryDto,
  UpdatePremiumDto,
} from './dto/premium.dto';
import { PremiumsService } from './premiums.service';
import { CurrentUserId } from '../common';

@ApiTags('Premiums')
@ApiCookieAuth()
@Controller('premiums')
export class PremiumsController {
  constructor(private readonly premiums: PremiumsService) {}

  @Post()
  @ApiOperation({
    summary:
      'Track an insurance premium: make its recurring bill, attach an existing one (importing its payments), or neither',
  })
  create(@CurrentUserId() userId: string, @Body() dto: CreatePremiumDto) {
    return this.premiums.create(userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List the premiums of a book with progress' })
  list(@CurrentUserId() userId: string, @Query() dto: PremiumQueryDto) {
    return this.premiums.findAll(userId, dto);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Get active premium totals, what is still to pay and the next due',
  })
  summary(@CurrentUserId() userId: string, @Query() dto: PremiumBookQueryDto) {
    return this.premiums.summary(userId, dto.bookId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a premium with its bill and payment history' })
  findOne(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.premiums.findOne(userId, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Edit a premium, attach or detach its bill; the schedule is locked once a premium is recorded',
  })
  update(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePremiumDto,
  ) {
    return this.premiums.update(userId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Delete a premium and reverse its payout; its payments stay as bill payments',
  })
  remove(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.premiums.remove(userId, id);
  }

  @Post(':id/payments')
  @ApiOperation({
    summary:
      'Pay the next premium: through its bill (as marking the bill paid), or as its own expense',
  })
  pay(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PayPremiumDto,
  ) {
    return this.premiums.pay(userId, id, dto);
  }

  @Delete(':id/payments/:paymentId')
  @ApiOperation({
    summary:
      "Reverse the latest payment, putting its bill's due date and sinking fund back",
  })
  reversePayment(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ) {
    return this.premiums.reversePayment(userId, id, paymentId);
  }

  @Post(':id/close')
  @ApiOperation({
    summary:
      'Record the maturity or surrender payout; its bill stops being due',
  })
  close(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ClosePremiumDto,
  ) {
    return this.premiums.close(userId, id, dto);
  }

  @Delete(':id/close')
  @ApiOperation({ summary: 'Reopen a paid-out premium and reverse its payout' })
  reopen(
    @CurrentUserId() userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.premiums.reopen(userId, id);
  }
}
