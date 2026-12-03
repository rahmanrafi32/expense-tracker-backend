import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { WalletKind } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsUUID,
  Matches,
} from 'class-validator';

export class CreateWalletDto {
  @ApiPropertyOptional({
    example: '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c',
    description:
      'Optional client-generated UUID (v4). Sending a create again with the same id returns the wallet already created.',
  })
  @IsOptional()
  @IsUUID('4')
  id?: string;

  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsUUID()
  bookId: string;

  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsUUID()
  paymentMethodId: string;

  @ApiPropertyOptional({
    enum: WalletKind,
    default: WalletKind.OTHER,
    description: 'Bank account, mobile financial service, cash or other',
  })
  @IsOptional()
  @IsEnum(WalletKind)
  kind?: WalletKind;

  @ApiPropertyOptional({
    example: '200.00',
    description:
      "Money already in the wallet when it is added. Not allowed for a book's first (main) wallet, whose balance is the book balance.",
  })
  @IsOptional()
  @Matches(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, {
    message:
      'Opening balance must be a non-negative amount with up to 2 decimals',
  })
  openingBalance?: string;

  @ApiPropertyOptional({ description: 'Pre-select this wallet in forms' })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
