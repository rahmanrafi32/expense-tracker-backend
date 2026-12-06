import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDate,
  IsDecimal,
  IsEnum,
  IsNotEmpty,
  IsString,
  IsUUID,
  IsOptional,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ExpenseFrequency, RecurringKind } from '@prisma/client';

export class CreateRecurringExpenseDto {
  @ApiPropertyOptional({
    example: '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c',
    description:
      'Optional client-generated UUID (v4) for offline-first clients. Sending a create again with the same id returns the record already created instead of a duplicate.',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID must be a valid UUID' })
  id?: string;

  @ApiProperty({ example: 'uuid-of-book' })
  @IsUUID()
  @IsNotEmpty()
  bookId: string;

  @ApiProperty({ example: 'Moon Metlife' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ example: '6352' })
  @IsDecimal(
    { decimal_digits: '0,2', force_decimal: false },
    {
      message:
        'Amount must be a valid decimal number with up to 2 decimal places',
    },
  )
  amount: string;

  @ApiProperty({
    enum: ExpenseFrequency,
    example: ExpenseFrequency.QUARTERLY,
  })
  @IsEnum(ExpenseFrequency)
  frequency: ExpenseFrequency;

  @ApiPropertyOptional({
    enum: RecurringKind,
    default: RecurringKind.EXPENSE,
    description:
      'EXPENSE: a bill paid to someone else. TRANSFER: your own money moved to another of your wallets (for example savings), recorded as a transfer when marked paid.',
  })
  @IsOptional()
  @IsEnum(RecurringKind)
  kind?: RecurringKind;

  @ApiPropertyOptional({
    example: '99348009-2d8d-4617-b56a-2871ec12b13d',
    description:
      'Category UUID. Required for an EXPENSE; a TRANSFER has no category and ignores it.',
  })
  @ValidateIf((dto: CreateRecurringExpenseDto) => !isTransfer(dto.kind))
  @IsNotEmpty({
    message: 'Category ID is required',
  })
  @IsUUID('all', {
    message: 'Category ID must be a valid UUID',
  })
  categoryId?: string;

  @ApiPropertyOptional({
    example: '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a',
    description:
      'TRANSFER only, and required for it: the wallet the money goes to, in this book or another of your books with the same currency.',
  })
  @ValidateIf((dto: CreateRecurringExpenseDto) => isTransfer(dto.kind))
  @IsNotEmpty({ message: 'Pick the wallet the money goes to' })
  @IsUUID('all', { message: 'Target wallet ID must be a valid UUID' })
  transferToWalletId?: string;

  @ApiPropertyOptional({
    example: '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a',
    description:
      "The wallet the bill is paid from; without one, the book's main wallet.",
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

  @ApiProperty({
    example: '2026-07-30T00:00:00.000Z',
    description: 'Next due date (ISO string)',
  })
  @IsDate()
  @Type(() => Date)
  nextDueDate: Date;
}

function isTransfer(kind: RecurringKind | undefined): boolean {
  return kind === RecurringKind.TRANSFER;
}
