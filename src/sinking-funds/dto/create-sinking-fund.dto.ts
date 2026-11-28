import {
  IsDateString,
  IsNotEmpty,
  IsDecimal,
  IsString,
  IsUUID,
  IsOptional,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateSinkingFundDto {
  @ApiPropertyOptional({
    example: '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c',
    description:
      'Optional client-generated UUID (v4) for offline-first clients. Sending a create again with the same id returns the record already created instead of a duplicate.',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID must be a valid UUID' })
  id?: string;

  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsNotEmpty()
  @IsUUID()
  bookId: string;

  @ApiProperty({ example: 'Car Servicing' })
  @IsNotEmpty()
  @IsString()
  name: string;

  @ApiProperty({ example: 15000 })
  @IsNotEmpty()
  @IsDecimal({
    decimal_digits: '0,2',
    force_decimal: false,
  })
  targetAmount: string;

  @ApiProperty({ example: '2026-11-30' })
  @IsNotEmpty()
  @IsDateString()
  deadline: string;

  @ApiProperty({
    example: '99348009-2d8d-4617-b56a-2871ec12b13d',
    description: 'Category UUID',
  })
  @IsNotEmpty({
    message: 'Category ID is required',
  })
  @IsUUID('all', {
    message: 'Category ID must be a valid UUID',
  })
  categoryId: string;
}
