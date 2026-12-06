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
import {
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { GoalsService } from './goals.service';
import { CreateGoalDto } from './dto/create-goal';
import { UpdateGoalDto } from './dto/update-goal';
import { CreateGoalDepositDto } from './dto/create-goal-deposit';
import { CurrentUserId } from '../common';

@Controller('goals')
@ApiTags('Goals')
@ApiCookieAuth()
export class GoalsController {
  constructor(private readonly goalsService: GoalsService) {}

  @Post()
  @ApiOperation({
    summary: 'Create a goal',
  })
  @ApiResponse({
    status: 201,
    description: 'Goal created successfully',
  })
  @ApiResponse({
    status: 404,
    description: 'Book not found',
  })
  create(@CurrentUserId() userId: string, @Body() dto: CreateGoalDto) {
    return this.goalsService.create(userId, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Get all goals for a book',
  })
  @ApiQuery({
    name: 'bookId',
    required: true,
    type: String,
    description: 'Book UUID',
  })
  @ApiResponse({
    status: 200,
    description:
      'Goals with progress, remaining amount, monthly requirement, and deposits',
  })
  findAll(
    @CurrentUserId() userId: string,
    @Query('bookId', new ParseUUIDPipe()) bookId: string,
  ) {
    return this.goalsService.findAllByBook(userId, bookId);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a goal by ID',
  })
  @ApiResponse({
    status: 200,
    description: 'Goal found',
  })
  @ApiResponse({
    status: 404,
    description: 'Goal not found',
  })
  findOne(
    @CurrentUserId() userId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.goalsService.findOne(userId, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update a goal',
  })
  @ApiResponse({
    status: 200,
    description: 'Goal updated successfully',
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid update, including target below saved amount',
  })
  @ApiResponse({
    status: 404,
    description: 'Goal not found',
  })
  update(
    @CurrentUserId() userId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateGoalDto,
  ) {
    return this.goalsService.update(userId, id, dto);
  }

  @Post(':id/deposits')
  @ApiOperation({
    summary: 'Add a deposit to a goal',
  })
  @ApiResponse({
    status: 201,
    description: 'Deposit added and saved amount updated',
  })
  @ApiResponse({
    status: 400,
    description: 'Deposit would exceed the goal target',
  })
  @ApiResponse({
    status: 404,
    description: 'Goal not found',
  })
  addDeposit(
    @CurrentUserId() userId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateGoalDepositDto,
  ) {
    return this.goalsService.addDeposit(userId, id, dto);
  }

  @Delete('deposits/:depositId')
  @ApiOperation({
    summary: 'Remove a goal deposit',
  })
  @ApiResponse({
    status: 200,
    description: 'Deposit removed and saved amount reversed',
  })
  @ApiResponse({
    status: 404,
    description: 'Deposit not found',
  })
  removeDeposit(
    @CurrentUserId() userId: string,
    @Param('depositId', new ParseUUIDPipe())
    depositId: string,
  ) {
    return this.goalsService.removeDeposit(userId, depositId);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a goal',
  })
  @ApiResponse({
    status: 200,
    description: 'Goal deleted successfully',
  })
  @ApiResponse({
    status: 404,
    description: 'Goal not found',
  })
  remove(
    @CurrentUserId() userId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.goalsService.remove(userId, id);
  }
}
