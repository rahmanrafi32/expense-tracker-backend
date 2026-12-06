import { Controller, Get, Post, Body, Param, Query } from '@nestjs/common';
import {
  ApiTags,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';

import { AllocationService } from './allocation.service';
import { CreateAllocationDto } from './dto/create-allocation.dto';
import { CurrentUserId } from '../common';

@Controller('allocations')
@ApiTags('Allocations')
@ApiCookieAuth()
export class AllocationController {
  constructor(private readonly allocationService: AllocationService) {}

  @Post()
  @ApiOperation({ summary: 'Allocate available money' })
  @ApiResponse({
    status: 201,
    description: 'Money allocated successfully',
  })
  create(@CurrentUserId() userId: string, @Body() dto: CreateAllocationDto) {
    return this.allocationService.create(userId, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Get allocation history for a book',
  })
  @ApiResponse({
    status: 200,
    description: 'List of allocation batches',
  })
  findAll(@CurrentUserId() userId: string, @Query('bookId') bookId: string) {
    return this.allocationService.findAllByBook(userId, bookId);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get allocation by id',
  })
  @ApiResponse({
    status: 200,
    description: 'Allocation details',
  })
  findOne(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.allocationService.findOne(userId, id);
  }
}
