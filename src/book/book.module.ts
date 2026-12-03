import { Module } from '@nestjs/common';
import { BookService } from './book.service';
import { BookController } from './book.controller';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';

@Module({
  controllers: [BookController],
  providers: [BookService, PrismaService, BalanceService],
})
export class BookModule {}
