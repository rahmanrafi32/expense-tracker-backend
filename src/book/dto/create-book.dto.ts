import {
  IsNotEmpty,
  IsString,
  IsUUID,
  MinLength,
  IsOptional,
  IsEnum,
  IsDecimal,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BookType, WalletKind } from '@prisma/client';
import { Currency } from '../enums/currency.enum';

/** The book's main wallet: the account its money is in. Created with the book. */
export class MainWalletDto {
  @ApiProperty({ example: 'City Bank' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Enter the wallet’s name' })
  @MaxLength(50)
  name: string;

  @ApiPropertyOptional({ enum: WalletKind, default: WalletKind.OTHER })
  @IsOptional()
  @IsEnum(WalletKind)
  kind?: WalletKind;

  @ApiPropertyOptional({
    example: '50000.00',
    description:
      'The amount in the account today. Recorded as an opening balance: it raises the book’s balance and is not income.',
  })
  @IsOptional()
  @Matches(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, {
    message:
      'Opening balance must be a non-negative amount with up to 2 decimals',
  })
  openingBalance?: string;
}

export class CreateBookDto {
  @ApiProperty({ example: 'Monthly Budget', description: 'Name of the book' })
  @IsNotEmpty({ message: 'Book name is required' })
  @IsString({ message: 'Book name must be a string' })
  @MinLength(3, { message: 'Book name must be at least 3 characters long' })
  name: string;

  @ApiProperty({
    example: '00000000-0000-4000-8000-000000000000',
    description: 'User UUID',
  })
  @IsNotEmpty({ message: 'User ID is required' })
  @IsUUID('4', { message: 'User ID must be a valid UUID' })
  userId: string;

  @ApiProperty({
    example: 'BDT',
    description: 'Currency code (ISO 4217)',
    enum: Currency,
    default: Currency.BDT,
    required: false,
  })
  @IsOptional()
  @IsEnum(Currency, {
    message: 'Currency must be a valid ISO 4217 currency code',
  })
  currency?: Currency = Currency.BDT;

  @ApiProperty({
    example: '51700',
    description: 'Expected monthly income/deposit for this book',
    required: false,
  })
  @IsOptional()
  @Transform(({ value }: { value: string | number | null | undefined }) =>
    typeof value === 'number' ? value.toString() : value,
  )
  @IsDecimal(
    { decimal_digits: '0,2', force_decimal: false },
    {
      message:
        'Monthly income must be a valid decimal number with up to 2 decimal places',
    },
  )
  monthlyIncome?: string;

  @ApiPropertyOptional({ enum: BookType, default: 'OPERATING' })
  @IsOptional()
  @IsEnum(BookType)
  type?: BookType;

  @ApiProperty({
    type: MainWalletDto,
    description:
      'Every book has a main wallet. The book and the wallet are created together, or neither is.',
  })
  @ValidateNested()
  @Type(() => MainWalletDto)
  @IsNotEmpty({ message: 'Add the book’s main wallet' })
  mainWallet: MainWalletDto;
}
