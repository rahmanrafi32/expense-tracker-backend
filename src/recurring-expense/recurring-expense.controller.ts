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
import {
  ApiTags,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';

import { RecurringExpenseService } from './recurring-expense.service';
import { CreateRecurringExpenseDto } from './dto/create-recurring-expense';
import { UpdateRecurringExpenseDto } from './dto/update-recurring-expense';
import { CurrentUserId } from '../common';

@Controller('recurring-expense')
@ApiTags('Recurring Expense')
@ApiCookieAuth()
export class RecurringExpenseController {
  constructor(
    private readonly recurringExpenseService: RecurringExpenseService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Create a recurring expense' })
  @ApiResponse({
    status: 201,
    description: 'Recurring expense created',
  })
  create(
    @CurrentUserId() userId: string,
    @Body() dto: CreateRecurringExpenseDto,
  ) {
    return this.recurringExpenseService.create(userId, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Get all recurring expenses for a book',
  })
  @ApiResponse({
    status: 200,
    description:
      'List of recurring expenses with monthly equivalent and days until due',
  })
  findAll(@CurrentUserId() userId: string, @Query('bookId') bookId: string) {
    return this.recurringExpenseService.findAllByBook(userId, bookId);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Get recurring expense summary stats for header cards',
  })
  @ApiResponse({
    status: 200,
    description:
      'Monthly total, due this month, next payment, and shortfall information',
  })
  getSummary(@CurrentUserId() userId: string, @Query('bookId') bookId: string) {
    return this.recurringExpenseService.getSummary(userId, bookId);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a recurring expense by id',
  })
  findOne(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.recurringExpenseService.findOne(userId, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update a recurring expense',
  })
  update(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateRecurringExpenseDto,
  ) {
    return this.recurringExpenseService.update(userId, id, dto);
  }

  @Patch(':id/mark-paid')
  @ApiOperation({
    summary: 'Mark recurring expense as paid and advance next due date',
  })
  markPaid(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.recurringExpenseService.markPaid(userId, id);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a recurring expense',
  })
  remove(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.recurringExpenseService.remove(userId, id);
  }
}
