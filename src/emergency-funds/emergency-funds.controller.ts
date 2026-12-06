import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  Query,
} from '@nestjs/common';
import {
  ApiTags,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';

import { EmergencyService } from './emergency-funds.service';
import { CreateEmergencyFundsDto } from './dto/create-emergency-fund.dto';
import { CurrentUserId } from '../common';

@Controller('emergency')
@ApiTags('Emergency Fund')
@ApiCookieAuth()
export class EmergencyController {
  constructor(private readonly emergencyService: EmergencyService) {}

  @Post()
  @ApiOperation({ summary: 'Log a withdrawal or repayment' })
  @ApiResponse({ status: 201, description: 'Entry created' })
  create(
    @CurrentUserId() userId: string,
    @Body() dto: CreateEmergencyFundsDto,
  ) {
    return this.emergencyService.create(userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Get all emergency entries for a book (paginated)' })
  @ApiResponse({ status: 200, description: 'Paginated entries newest first' })
  findAll(
    @CurrentUserId() userId: string,
    @Query('bookId') bookId: string,
    @Query('cursor') cursor: string = '',
    @Query('limit') limit?: string,
  ) {
    return this.emergencyService.findAllByBook(
      userId,
      bookId,
      cursor,
      limit ? parseInt(limit, 10) : 20,
    );
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Get emergency fund summary — borrowed, repaid, net owed',
  })
  @ApiResponse({
    status: 200,
    description: 'Summary totals and last withdrawal',
  })
  getSummary(@CurrentUserId() userId: string, @Query('bookId') bookId: string) {
    return this.emergencyService.getSummary(userId, bookId);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an emergency entry' })
  remove(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.emergencyService.remove(userId, id);
  }
}
