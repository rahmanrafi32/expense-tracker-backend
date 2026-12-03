import {
  IsDateString,
  IsBoolean,
  IsDecimal,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TransactionType } from '../enums/transaction-type.enum';

export class UpdateTransactionDto {
  @ApiPropertyOptional({
    example: false,
    description:
      'Indicates whether the transaction should be automatically allocated to a category based on its remark. If true, the system will attempt to match the remark with existing categories and allocate accordingly. If false, the transaction will not be auto-allocated.',
  })
  @IsOptional()
  @IsBoolean({ message: 'Auto allocate must be a boolean value' })
  autoAllocate?: boolean;

  @IsOptional()
  @ApiProperty({ example: 'INCOME', enum: TransactionType, required: false })
  @IsEnum(TransactionType, {
    message: 'Type must be a valid transaction type',
  })
  type?: TransactionType;

  @IsOptional()
  @ApiProperty({ example: '2026-06-04', required: false })
  @IsDateString(
    {},
    {
      message: 'Date must be a valid ISO 8601 date string (e.g., YYYY-MM-DD)',
    },
  )
  date?: string;

  @IsOptional()
  @ApiProperty({ example: 55.5, required: false })
  @IsDecimal(
    { decimal_digits: '0,2', force_decimal: false },
    {
      message:
        'Amount must be a valid decimal number with up to 2 decimal places',
    },
  )
  amount?: string;

  @IsOptional()
  @ApiProperty({ example: 'Bought coffee', required: false })
  @IsString({
    message: 'Remark must be a valid string',
  })
  remark?: string;

  @ApiPropertyOptional({
    example: '99348009-2d8d-4617-b56a-2871ec12b13d',
  })
  @IsOptional()
  @IsUUID('all', {
    message: 'Category ID must be a valid UUID',
  })
  categoryId?: string;

  @ApiPropertyOptional({
    example: '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a',
    description: 'Moves the row to another wallet of its book.',
  })
  @IsOptional()
  @IsUUID('all', { message: 'Wallet ID must be a valid UUID' })
  walletId?: string;

  @ApiPropertyOptional({
    example: '11111111-2222-4333-8444-555555555555',
    deprecated: true,
    description: 'Deprecated: send walletId.',
  })
  @IsOptional()
  @IsUUID('all', {
    message: 'Payment method ID must be a valid UUID',
  })
  paymentMethodId?: string;
}
