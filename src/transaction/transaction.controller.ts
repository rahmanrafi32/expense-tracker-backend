import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseUUIDPipe,
  Patch,
  Delete,
  Query,
  UseGuards,
  Req,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { TransactionService } from './transaction.service';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import { ExportTransactionsQueryDto } from './dto/export-transactions-query.dto';
import { AuthGuard } from '@nestjs/passport';
import { type AuthenticatedRequest } from '../common';

@Controller('transactions')
@ApiTags('Transactions')
@ApiBearerAuth('jwt')
@UseGuards(AuthGuard('jwt'))
export class TransactionController {
  constructor(private readonly transactionService: TransactionService) {}

  @Post('add')
  @ApiOperation({ summary: 'Add a transaction' })
  @ApiResponse({ status: 201, description: 'Transaction created' })
  create(
    @Req() req: AuthenticatedRequest,
    @Body() createTransactionDto: CreateTransactionDto,
  ) {
    return this.transactionService.create(
      req.user.userId,
      createTransactionDto,
    );
  }

  @Get()
  @ApiOperation({ summary: 'Get transactions by book with filters' })
  @ApiResponse({ status: 200, description: 'Paginated list of transactions' })
  findAll(
    @Req() req: AuthenticatedRequest,
    @Query('bookId') bookId: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('type') type?: string,
    @Query('sortBy') sortBy?: string,
    @Query('month') month?: string,
    @Query('year') year?: string,
    @Query('categoryId') categoryId?: string,
    @Query('paymentMethodId') paymentMethodId?: string,
    @Query('walletId', new ParseUUIDPipe({ optional: true }))
    walletId?: string,
  ) {
    return this.transactionService.findAllByBook(
      req.user.userId,
      bookId,
      cursor,
      limit ? parseInt(limit, 10) : 20,
      search,
      type,
      sortBy,
      month ? parseInt(month, 10) : undefined,
      year ? parseInt(year, 10) : undefined,
      categoryId,
      paymentMethodId,
      walletId,
    );
  }

  // Declared before `:id` so `/transactions/export` isn't matched as a transaction id.
  @Get('export')
  @ApiOperation({
    summary:
      'Get every transaction of a book for export, optionally within a date range',
  })
  @ApiResponse({
    status: 200,
    description: 'All matching transactions, newest first',
  })
  findAllForExport(
    @Req() req: AuthenticatedRequest,
    @Query() query: ExportTransactionsQueryDto,
  ) {
    return this.transactionService.findAllForExport(req.user.userId, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get transaction by id' })
  @ApiResponse({ status: 200, description: 'Transaction details' })
  findOne(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.transactionService.findOne(req.user.userId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a transaction' })
  @ApiResponse({ status: 200, description: 'Updated transaction' })
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() updateTransactionDto: UpdateTransactionDto,
  ) {
    return this.transactionService.update(
      req.user.userId,
      id,
      updateTransactionDto,
    );
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a transaction' })
  @ApiResponse({ status: 200, description: 'Deleted transaction' })
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.transactionService.remove(req.user.userId, id);
  }
}
