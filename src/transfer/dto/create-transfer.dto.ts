import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { TIMESTAMP } from '../../common/posted-at';

/** A non-negative amount with up to two decimals, as a string. */
export const MONEY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

export class CreateTransferDto {
  @ApiPropertyOptional({
    example: '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c',
    description:
      'Optional client-generated UUID (v4). Sending a create again with the same id returns the transfer already created.',
  })
  @IsOptional()
  @IsUUID('4')
  id?: string;

  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsUUID()
  fromBookId: string;

  @ApiPropertyOptional({ description: 'The source wallet, in the source book' })
  @IsOptional()
  @IsUUID()
  fromWalletId?: string;

  @ApiPropertyOptional({
    deprecated: true,
    description:
      "Deprecated: send fromWalletId. The source wallet's payment method",
  })
  @IsOptional()
  @IsUUID()
  fromPaymentMethodId?: string;

  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsUUID()
  toBookId: string;

  @ApiPropertyOptional({ description: 'The target wallet, in the target book' })
  @IsOptional()
  @IsUUID()
  toWalletId?: string;

  @ApiPropertyOptional({
    deprecated: true,
    description:
      "Deprecated: send toWalletId. The target wallet's payment method",
  })
  @IsOptional()
  @IsUUID()
  toPaymentMethodId?: string;

  @ApiProperty({ example: '2000.00' })
  @Matches(MONEY, {
    message: 'Amount must be a non-negative amount with up to 2 decimals',
  })
  amount: string;

  @ApiPropertyOptional({
    example: '10.00',
    description:
      'Charged by the bank or wallet. Recorded as a "Fees & charges" expense from the source wallet.',
  })
  @IsOptional()
  @Matches(MONEY, {
    message: 'Fee must be a non-negative amount with up to 2 decimals',
  })
  fee?: string;

  @ApiProperty({
    example: '2026-12-02T11:00:00.000Z',
    description: 'When the money moved, with a time zone',
  })
  @Matches(TIMESTAMP, { message: 'Date must be a timestamp with a time zone' })
  @IsISO8601({ strict: true })
  date: string;

  @ApiPropertyOptional({ example: 'Top up for the week' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remark?: string;

  @ApiPropertyOptional({
    description:
      'Allocate the money to goals and sinking funds when it arrives in another book. Defaults to true for an ESCROW target book.',
  })
  @IsOptional()
  @IsBoolean()
  autoAllocate?: boolean;
}
