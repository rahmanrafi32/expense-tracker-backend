import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDate,
  IsDecimal,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ExpenseFrequency, ExpenseStatus, RecurringKind } from '@prisma/client';

export class UpdateRecurringExpenseDto {
  @ApiPropertyOptional({ example: 'Moon MetLife' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: '6352' })
  @IsOptional()
  @IsDecimal(
    { decimal_digits: '0,2', force_decimal: false },
    {
      message:
        'Amount must be a valid decimal number with up to 2 decimal places',
    },
  )
  amount?: string;

  @ApiPropertyOptional({
    enum: RecurringKind,
    description:
      'Switch between a bill (EXPENSE) and a transfer to another of your wallets (TRANSFER). Switching to TRANSFER needs transferToWalletId; switching to EXPENSE needs categoryId.',
  })
  @IsOptional()
  @IsEnum(RecurringKind)
  kind?: RecurringKind;

  @ApiPropertyOptional({
    example: '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a',
    description:
      'TRANSFER only: the wallet the money goes to, in this book or another of your books with the same currency.',
  })
  @IsOptional()
  @IsUUID('all', { message: 'Target wallet ID must be a valid UUID' })
  transferToWalletId?: string;

  @ApiPropertyOptional({
    example: '99348009-2d8d-4617-b56a-2871ec12b13d',
    description: 'Category UUID (EXPENSE only)',
  })
  @IsOptional()
  @IsUUID('all', {
    message: 'Category ID must be a valid UUID',
  })
  categoryId?: string;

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

  @ApiPropertyOptional({ enum: ExpenseFrequency })
  @IsOptional()
  @IsEnum(ExpenseFrequency)
  frequency?: ExpenseFrequency;

  @ApiPropertyOptional({
    example: '2026-07-30T00:00:00.000Z',
    description: 'Next due date (ISO string)',
  })
  @IsOptional()
  @IsDate()
  @Type(() => Date)
  nextDueDate?: Date;

  @ApiPropertyOptional({
    enum: ExpenseStatus,
    description: 'Mark as PAID / UNPAID (OVERDUE is usually computed)',
  })
  @IsOptional()
  @IsEnum(ExpenseStatus)
  status?: ExpenseStatus;
}
