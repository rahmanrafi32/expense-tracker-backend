import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { DpsStatus } from '@prisma/client';
import { IsPostedAt } from '../../common/posted-at';

const MONEY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^(?:100(?:\.0{1,2})?|[1-9]?\d(?:\.\d{1,2})?)$/;
const optional = (_object: unknown, value: unknown) => value !== undefined;
const nullable = (_object: unknown, value: unknown) =>
  value !== undefined && value !== null;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

class DpsDetailsDto {
  @ApiPropertyOptional({ nullable: true, example: 'Savings ••4821' })
  @ValidateIf(nullable)
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  accountLabel?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '8.50' })
  @ValidateIf(nullable)
  @Matches(RATE, { message: 'interestRate must be between 0 and 100' })
  interestRate?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '750000.00' })
  @ValidateIf(nullable)
  @Matches(MONEY)
  maturityAmount?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

export class CreateDpsDto extends DpsDetailsDto {
  @ApiProperty()
  @IsUUID()
  bookId: string;

  @ApiProperty({ example: 'Dutch-Bangla Bank' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  bankName: string;

  @ApiProperty({ example: '5000.00' })
  @Matches(MONEY)
  installmentAmount: string;

  @ApiProperty({ example: 60 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(600)
  tenureMonths: number;

  @ApiProperty({
    example: '2026-01-10',
    description: 'First installment due date',
  })
  @Matches(DATE)
  startDate: string;
}

export class UpdateDpsDto extends DpsDetailsDto {
  @ApiPropertyOptional()
  @ValidateIf(optional)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  bankName?: string;

  @ApiPropertyOptional({ description: 'Only while no installment is recorded' })
  @ValidateIf(optional)
  @Matches(MONEY)
  installmentAmount?: string;

  @ApiPropertyOptional({ description: 'Only while no installment is recorded' })
  @ValidateIf(optional)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(600)
  tenureMonths?: number;

  @ApiPropertyOptional({ description: 'Only while no installment is recorded' })
  @ValidateIf(optional)
  @Matches(DATE)
  startDate?: string;
}

export class DpsPaymentDto {
  @ApiProperty({ example: '5000.00' })
  @Matches(MONEY)
  amount: string;

  @ApiProperty({ example: '2026-11-16' })
  @Matches(DATE)
  date: string;

  @IsPostedAt()
  postedAt?: string;

  @ApiPropertyOptional({
    description:
      "The wallet the money went in or out of; without one, the book's main wallet.",
  })
  @ValidateIf(optional)
  @IsUUID()
  walletId?: string;

  @ApiPropertyOptional({
    deprecated: true,
    description: 'Deprecated: send walletId.',
  })
  @ValidateIf(optional)
  @IsUUID()
  paymentMethodId?: string;

  @ApiPropertyOptional()
  @ValidateIf(optional)
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class DpsInstallmentDto extends DpsPaymentDto {
  @ApiPropertyOptional({
    example: '50.00',
    description: 'Late fine paid with the installment',
  })
  @ValidateIf(optional)
  @Matches(MONEY)
  fineAmount?: string;
}

export const DPS_CLOSE_KINDS = [DpsStatus.MATURED, DpsStatus.ENCASHED] as const;
export type DpsCloseKind = (typeof DPS_CLOSE_KINDS)[number];

export class CloseDpsDto extends DpsPaymentDto {
  @ApiProperty({ enum: DPS_CLOSE_KINDS })
  @IsIn(DPS_CLOSE_KINDS)
  kind: DpsCloseKind;
}

export class DpsBookQueryDto {
  @ApiProperty()
  @IsUUID()
  bookId: string;
}

export class DpsQueryDto extends DpsBookQueryDto {
  @ApiPropertyOptional({ enum: DpsStatus })
  @ValidateIf(optional)
  @IsEnum(DpsStatus)
  status?: DpsStatus;
}
