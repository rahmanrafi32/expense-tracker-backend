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
} from '@nestjs/common';
import {
  ApiTags,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { TransactionService } from './transaction.service';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import { ExportTransactionsQueryDto } from './dto/export-transactions-query.dto';
import { CurrentUserId } from '../common';

@Controller('transactions')
@ApiTags('Transactions')
@ApiCookieAuth()
export class TransactionController {
  constructor(private readonly transactionService: TransactionService) {}

  @Post('add')
  @ApiOperation({ summary: 'Add a transaction' })
  @ApiResponse({ status: 201, description: 'Transaction created' })
  create(
    @CurrentUserId() userId: string,
    @Body() createTransactionDto: CreateTransactionDto,
  ) {
    return this.transactionService.create(userId, createTransactionDto);
  }

  @Get()
  @ApiOperation({ summary: 'Get transactions by book with filters' })
  @ApiResponse({ status: 200, description: 'Paginated list of transactions' })
  findAll(
    @CurrentUserId() userId: string,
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
      userId,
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
    @CurrentUserId() userId: string,
    @Query() query: ExportTransactionsQueryDto,
  ) {
    return this.transactionService.findAllForExport(userId, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get transaction by id' })
  @ApiResponse({ status: 200, description: 'Transaction details' })
  findOne(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.transactionService.findOne(userId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a transaction' })
  @ApiResponse({ status: 200, description: 'Updated transaction' })
  update(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Body() updateTransactionDto: UpdateTransactionDto,
  ) {
    return this.transactionService.update(userId, id, updateTransactionDto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a transaction' })
  @ApiResponse({ status: 200, description: 'Deleted transaction' })
  remove(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.transactionService.remove(userId, id);
  }
}
