import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsDecimal,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';
import { MONEY } from '../../transfer/dto/create-transfer.dto';
import { EmergencyEntryKind } from '../enums/emergency-entry-kind.enum';
import { EmergencyEntryType } from '../enums/emergency-entry-type.enum';

export { EmergencyEntryKind } from '../enums/emergency-entry-kind.enum';
export { EmergencyEntryType } from '../enums/emergency-entry-type.enum';

export class CreateEmergencyFundsDto {
  @ApiProperty({ example: 'uuid-of-book' })
  @IsUUID()
  @IsNotEmpty()
  bookId: string;

  @ApiProperty({
    enum: EmergencyEntryType,
    example: EmergencyEntryType.WITHDRAWAL,
  })
  @IsEnum(EmergencyEntryType)
  type: EmergencyEntryType;

  @ApiPropertyOptional({
    enum: EmergencyEntryKind,
    default: EmergencyEntryKind.CASH,
    description:
      'CASH: spent from, or received into, this book from outside your books (with a category). TRANSFER: moved to or from a wallet in another of your books (no category).',
  })
  @IsEnum(EmergencyEntryKind)
  @IsOptional()
  kind?: EmergencyEntryKind;

  @ApiProperty({
    example: '5000.00',
    description: 'Emergency fund amount',
  })
  @IsDecimal({
    decimal_digits: '0,2',
    force_decimal: false,
  })
  amount: string;

  @ApiProperty({
    example: 'Medical emergency',
  })
  @IsString()
  @IsNotEmpty()
  remark: string;

  @ApiPropertyOptional({
    example: 'uuid-of-category',
    description: 'Category ID. Required for CASH; a TRANSFER has none.',
  })
  @IsUUID()
  @IsOptional()
  categoryId?: string;

  @ApiProperty({
    required: false,
    description:
      "This book's wallet the money went in or out of; without one, the book's main wallet. Required for TRANSFER.",
  })
  @IsUUID()
  @IsOptional()
  walletId?: string;

  @ApiPropertyOptional({
    description:
      'TRANSFER withdrawal: the wallet, in another of your books, the money went to.',
  })
  @IsUUID()
  @IsOptional()
  transferToWalletId?: string;

  @ApiPropertyOptional({
    description:
      'TRANSFER repayment: the wallet, in another of your books, the money came from.',
  })
  @IsUUID()
  @IsOptional()
  transferFromWalletId?: string;

  @ApiPropertyOptional({
    example: '15.00',
    description:
      'TRANSFER only: charged by the bank or wallet, recorded as a "Fees & charges" expense from the wallet the money left. Not owed back.',
  })
  @IsOptional()
  @Matches(MONEY, {
    message: 'Fee must be a non-negative amount with up to 2 decimals',
  })
  fee?: string;

  @ApiProperty({
    required: false,
    deprecated: true,
    description: 'Deprecated: send walletId.',
  })
  @IsUUID()
  @IsOptional()
  paymentMethodId?: string;

  @ApiProperty({
    required: false,
    example: '2026-08-10T10:00:00.000Z',
  })
  @IsDateString()
  @IsOptional()
  date?: string;
}
