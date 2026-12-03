import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  Delete,
  UseGuards,
  Request,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { BookService } from './book.service';
import { CreateBookDto } from './dto/create-book.dto';
import { UpdateBookDto } from './dto/update-book.dto';
import { AuthGuard } from '@nestjs/passport';
@Controller('books')
@ApiTags('Books')
@ApiBearerAuth('jwt')
@UseGuards(AuthGuard('jwt'))
export class BookController {
  constructor(private readonly bookService: BookService) {}

  @Post('create')
  @ApiOperation({ summary: 'Create a book' })
  @ApiResponse({ status: 201, description: 'Book created' })
  create(
    @Body() createBookDto: CreateBookDto,
    @Request() req: { user?: { userId: string } },
  ) {
    // The owner is the signed-in user; a userId in the body is ignored.
    return this.bookService.create(req.user?.userId ?? '', createBookDto);
  }

  @Get()
  @ApiOperation({ summary: "Get the signed-in user's books" })
  @ApiResponse({ status: 200, description: 'List of books' })
  findAll(@Request() req: { user?: { userId: string } }) {
    // Older clients send ?userId=; it is ignored, so nobody can list another user's books.
    return this.bookService.findAllByUser(req.user?.userId ?? '');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a book by id' })
  @ApiResponse({ status: 200, description: 'Book details' })
  findOne(
    @Param('id') id: string,
    @Request() req: { user?: { userId: string } },
  ) {
    return this.bookService.findOwned(id, req.user?.userId ?? '');
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a book' })
  @ApiResponse({ status: 200, description: 'Updated book' })
  update(
    @Param('id') id: string,
    @Body() updateBookDto: UpdateBookDto,
    @Request() req: { user?: { userId: string } },
  ) {
    const userId: string = req.user?.userId || '';
    return this.bookService.update(id, updateBookDto, userId);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a book' })
  @ApiResponse({ status: 200, description: 'Deleted book' })
  remove(
    @Param('id') id: string,
    @Request() req: { user?: { userId: string } },
  ) {
    const userId: string = req.user?.userId || '';
    return this.bookService.remove(id, userId);
  }
}
