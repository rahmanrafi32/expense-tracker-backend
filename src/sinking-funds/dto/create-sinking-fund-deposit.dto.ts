import {
  IsDateString,
  IsNotEmpty,
  IsDecimal,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateSinkingFundDepositDto {
  @ApiPropertyOptional({
    example: '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c',
    description:
      'Optional client-generated UUID (v4) for offline-first clients. Sending a create again with the same id returns the record already created instead of a duplicate.',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID must be a valid UUID' })
  id?: string;

  @ApiProperty({ example: 5000 })
  @IsNotEmpty()
  @IsDecimal({
    decimal_digits: '0,2',
    force_decimal: false,
  })
  amount: string;

  @ApiProperty({ example: 'Saved from this months surplus', required: false })
  @IsOptional()
  @IsString()
  note?: string;

  @ApiProperty({ example: '2026-08-01', required: false })
  @IsOptional()
  @IsDateString()
  date?: string;
}
