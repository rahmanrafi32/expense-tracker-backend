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
  Request,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthenticatedRequest } from '../common';
import {
  CloseDpsDto,
  CreateDpsDto,
  DpsBookQueryDto,
  DpsInstallmentDto,
  DpsQueryDto,
  UpdateDpsDto,
} from './dto/dps.dto';
import { DpsService } from './dps.service';

@ApiTags('DPS')
@ApiCookieAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('dps')
export class DpsController {
  constructor(private readonly dps: DpsService) {}

  @Post()
  @ApiOperation({ summary: 'Start tracking a DPS (no cash moves)' })
  create(@Request() req: AuthenticatedRequest, @Body() dto: CreateDpsDto) {
    return this.dps.create(req.user.userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List DPS accounts of a book with progress' })
  list(@Request() req: AuthenticatedRequest, @Query() dto: DpsQueryDto) {
    return this.dps.findAll(req.user.userId, dto);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Get active DPS totals and the next installment due',
  })
  summary(@Request() req: AuthenticatedRequest, @Query() dto: DpsBookQueryDto) {
    return this.dps.summary(req.user.userId, dto.bookId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a DPS with its installment history' })
  findOne(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dps.findOne(req.user.userId, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Edit a DPS; the schedule is editable only before any installment',
  })
  update(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDpsDto,
  ) {
    return this.dps.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a DPS and reverse its installment and payout transactions',
  })
  remove(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dps.remove(req.user.userId, id);
  }

  @Post(':id/installments')
  @ApiOperation({ summary: 'Record the next installment and post its expense' })
  pay(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DpsInstallmentDto,
  ) {
    return this.dps.payInstallment(req.user.userId, id, dto);
  }

  @Delete(':id/installments/:installmentId')
  @ApiOperation({ summary: 'Reverse the latest installment' })
  reverse(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('installmentId', ParseUUIDPipe) installmentId: string,
  ) {
    return this.dps.reverseInstallment(req.user.userId, id, installmentId);
  }

  @Post(':id/close')
  @ApiOperation({
    summary: 'Close a DPS (matured or encashed) and post its payout',
  })
  close(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseDpsDto,
  ) {
    return this.dps.close(req.user.userId, id, dto);
  }

  @Delete(':id/close')
  @ApiOperation({ summary: 'Reopen a closed DPS and reverse its payout' })
  reopen(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dps.reopen(req.user.userId, id);
  }
}
