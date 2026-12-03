import {
  IsDateString,
  IsDecimal,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';
import { TransactionType } from '../enums/transaction-type.enum';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateTransactionDto {
  @ApiPropertyOptional({
    example: '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c',
    description:
      'Optional client-generated UUID (v4) for offline-first clients. Sending a create again with the same id returns the record already created instead of a duplicate.',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID must be a valid UUID' })
  id?: string;

  @ApiProperty({
    example: '00000000-0000-4000-8000-000000000000',
    description: 'Book UUID',
  })
  @IsNotEmpty({ message: 'Book ID is required' })
  @IsUUID('all', { message: 'Book ID must be a valid UUID' })
  bookId: string;

  @ApiProperty({ example: 'INCOME', enum: TransactionType })
  @IsNotEmpty({ message: 'Transaction type is required' })
  @IsEnum(TransactionType, { message: 'Type must be a valid transaction type' })
  type: TransactionType;

  @ApiProperty({ example: '2026-06-04', description: 'ISO date string' })
  @IsNotEmpty({ message: 'Date is required' })
  @IsDateString(
    {},
    { message: 'Date must be a valid ISO 8601 date string (e.g., YYYY-MM-DD)' },
  )
  date: string;

  @ApiProperty({ example: 100.5, description: 'Transaction amount' })
  @IsNotEmpty({ message: 'Amount is required' })
  @IsDecimal(
    { decimal_digits: '0,2', force_decimal: false },
    {
      message:
        'Amount must be a valid decimal number with up to 2 decimal places',
    },
  )
  amount: string;

  @ApiPropertyOptional({
    example: true,
    description:
      'Whether this income should be automatically allocated. Defaults to true for escrow books and false for operating books. Only applies to income transactions.',
  })
  @IsOptional()
  @IsBoolean({ message: 'Auto allocate must be a boolean value' })
  autoAllocate?: boolean;

  @ApiProperty({ example: 'Salary for June', required: false })
  @IsOptional()
  @IsString({ message: 'Remark must be a valid string' })
  remark?: string;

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

  @ApiPropertyOptional({
    example: '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a',
    description:
      "The wallet the money went in or out of, a wallet of the transaction's book. Without one (and without a payment method) the row goes in the book's main wallet.",
  })
  @IsOptional()
  @IsUUID('all', { message: 'Wallet ID must be a valid UUID' })
  walletId?: string;

  @ApiPropertyOptional({
    example: '11111111-2222-4333-8444-555555555555',
    deprecated: true,
    description:
      'Deprecated: send walletId. Apps from before wallet ids send a payment method; the row goes in its wallet.',
  })
  @IsOptional()
  @IsUUID('all', {
    message: 'Payment method ID must be a valid UUID',
  })
  paymentMethodId?: string;
}
