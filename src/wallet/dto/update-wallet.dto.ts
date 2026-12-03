import { ApiPropertyOptional } from '@nestjs/swagger';
import { WalletKind } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsString,
  MaxLength,
  IsEnum,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class UpdateWalletDto {
  @ApiPropertyOptional({
    example: 'Pocket cash',
    description: 'Renames the wallet in this book only. Unique in the book',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Enter the wallet’s name' })
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({
    enum: WalletKind,
    description: 'Bank account, mobile financial service, cash or other',
  })
  @IsOptional()
  @IsEnum(WalletKind)
  kind?: WalletKind;

  @ApiPropertyOptional({
    description:
      "true makes this the book's default wallet. false on the default hands it back to the main wallet",
  })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @ApiPropertyOptional({ example: 2 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;

  @ApiPropertyOptional({
    description:
      'Archive (hide) or unarchive. Only non-main wallets at a zero balance can be archived',
  })
  @IsOptional()
  @IsBoolean()
  archived?: boolean;

  @ApiPropertyOptional({
    example: '200.00',
    description: 'Corrects a non-main wallet’s opening balance. 0 removes it',
  })
  @IsOptional()
  @Matches(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, {
    message:
      'Opening balance must be a non-negative amount with up to 2 decimals',
  })
  openingBalance?: string;
}
