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
import { CurrentUserId } from '../common';
import { BookService } from './book.service';
import { BookSummariesService } from './book-summaries.service';
import { BookSummariesQueryDto } from './dto/book-summaries-query.dto';
import { CreateBookDto } from './dto/create-book.dto';
import { UpdateBookDto } from './dto/update-book.dto';

@Controller('books')
@ApiTags('Books')
@ApiCookieAuth()
export class BookController {
  constructor(
    private readonly bookService: BookService,
    private readonly bookSummaries: BookSummariesService,
  ) {}

  @Post('create')
  @ApiOperation({ summary: 'Create a book' })
  @ApiResponse({ status: 201, description: 'Book created' })
  create(
    @Body() createBookDto: CreateBookDto,
    @CurrentUserId() userId: string,
  ) {
    // The owner is the signed-in user; a userId in the body is ignored.
    return this.bookService.create(userId, createBookDto);
  }

  @Get()
  @ApiOperation({ summary: "Get the signed-in user's books" })
  @ApiResponse({
    status: 200,
    description:
      'List of books, each with its unallocated money (`unallocatedAmount`)',
  })
  findAll(@CurrentUserId() userId: string) {
    // Older clients send ?userId=; it is ignored, so nobody can list another user's books.
    return this.bookService.findAllByUser(userId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a book by id' })
  @ApiResponse({
    status: 200,
    description:
      'Book details, with its unallocated money (`unallocatedAmount`)',
  })
  findOne(@Param('id') id: string, @CurrentUserId() userId: string) {
    return this.bookService.findOwned(id, userId);
  }

  @Get(':id/summaries')
  @ApiOperation({
    summary: 'Get several of a book’s summaries in one request',
  })
  @ApiResponse({
    status: 200,
    description:
      'The summaries asked for, each as its own endpoint returns it (`/recurring-expense/summary`, `/dps/summary`, `/emergency/summary`)',
  })
  summaries(
    @Param('id') id: string,
    @Query() query: BookSummariesQueryDto,
    @CurrentUserId() userId: string,
  ) {
    return this.bookSummaries.find(userId, id, query.include);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a book' })
  @ApiResponse({ status: 200, description: 'Updated book' })
  update(
    @Param('id') id: string,
    @Body() updateBookDto: UpdateBookDto,
    @CurrentUserId() userId: string,
  ) {
    return this.bookService.update(id, updateBookDto, userId);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a book' })
  @ApiResponse({ status: 200, description: 'Deleted book' })
  remove(@Param('id') id: string, @CurrentUserId() userId: string) {
    return this.bookService.remove(id, userId);
  }
}
