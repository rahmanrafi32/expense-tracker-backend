import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ExpenseFrequency, PremiumStatus, RecurringKind } from '@prisma/client';
import { IsPostedAt } from '../../common/posted-at';

const MONEY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const optional = (_object: unknown, value: unknown) => value !== undefined;
const nullable = (_object: unknown, value: unknown) =>
  value !== undefined && value !== null;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** The recurring bill a new premium makes to pay it. */
export class PremiumBillDto {
  @ApiPropertyOptional({
    enum: RecurringKind,
    default: RecurringKind.EXPENSE,
    description:
      'EXPENSE: the premium is paid to the insurer. TRANSFER: your own money is moved to another of your wallets (for example a savings book) each period.',
  })
  @IsOptional()
  @IsEnum(RecurringKind)
  kind?: RecurringKind;

  @ApiPropertyOptional({
    description:
      "The wallet the premium is paid from; without one, the book's main wallet.",
  })
  @IsOptional()
  @IsUUID()
  walletId?: string;

  @ApiPropertyOptional({
    description:
      'TRANSFER only, and required for it: the wallet the money goes to.',
  })
  @ValidateIf((dto: PremiumBillDto) => dto.kind === RecurringKind.TRANSFER)
  @IsNotEmpty({ message: 'Pick the wallet the money goes to' })
  @IsUUID()
  transferToWalletId?: string;
}

class PremiumDetailsDto {
  @ApiPropertyOptional({ nullable: true, example: 'MetLife Bangladesh' })
  @ValidateIf(nullable)
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  provider?: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'MLB-0045821' })
  @ValidateIf(nullable)
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  policyNumber?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '2036-03-10' })
  @ValidateIf(nullable)
  @Matches(DATE)
  maturityDate?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '850000.00',
    description: 'The payout expected at maturity',
  })
  @ValidateIf(nullable)
  @Matches(MONEY)
  maturityAmount?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '1000000.00',
    description: "The policy's face amount (what it pays on a claim)",
  })
  @ValidateIf(nullable)
  @Matches(MONEY)
  faceAmount?: string | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 90,
    example: 30,
    description:
      'Days after a due date the insurer still accepts the premium (default 30, or 15 for monthly). It shows as due, not overdue, until they end.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(90)
  graceDays?: number;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "The category of the premium's payments. Required to create its bill (an EXPENSE) or to pay a premium that has no bill.",
  })
  @ValidateIf(nullable)
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @ApiPropertyOptional({
    example: 7,
    description:
      'How many premiums of the policy are paid so far, all of them, including those recorded in the app. The rest (paid before the app) are kept as opening figures.',
  })
  @ValidateIf(optional)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1200)
  paidSoFarCount?: number;

  @ApiPropertyOptional({
    example: '84000.00',
    description:
      'With paidSoFarCount: the total of those premiums. Without it, paidSoFarCount premiums of `amount` each.',
  })
  @ValidateIf(optional)
  @Matches(MONEY)
  paidSoFarAmount?: string;
}

export class CreatePremiumDto extends PremiumDetailsDto {
  @ApiPropertyOptional({
    description:
      'Optional client-generated UUID (v4). Sending the create again with the same id returns the premium already created.',
  })
  @IsOptional()
  @IsUUID('4')
  id?: string;

  @ApiProperty()
  @IsUUID()
  bookId: string;

  @ApiProperty({ example: 'MetLife pension plan' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @ApiProperty({ example: '12000.00', description: 'One premium' })
  @Matches(MONEY)
  amount: string;

  @ApiProperty({ enum: ExpenseFrequency, example: ExpenseFrequency.YEARLY })
  @IsEnum(ExpenseFrequency)
  frequency: ExpenseFrequency;

  @ApiProperty({
    example: '2021-03-10',
    description: "Due date of the policy's first premium",
  })
  @Matches(DATE)
  firstDueDate: string;

  @ApiProperty({
    example: 15,
    description: 'How many premiums the policy has',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1200)
  totalPremiums: number;

  @ApiPropertyOptional({
    description:
      'Attach this existing recurring bill. Its earlier payments are imported, and its sinking fund keeps what it has saved. Its amount and frequency must match.',
  })
  @ValidateIf(optional)
  @IsUUID()
  recurringExpenseId?: string;

  @ApiPropertyOptional({
    type: PremiumBillDto,
    description:
      'Make a new recurring bill that pays this premium (a bill that is not monthly gets its sinking fund). Leave out both this and recurringExpenseId for a premium without a bill.',
  })
  @ValidateIf(optional)
  @ValidateNested()
  @Type(() => PremiumBillDto)
  bill?: PremiumBillDto;
}

export class UpdatePremiumDto extends PremiumDetailsDto {
  @ApiPropertyOptional()
  @ValidateIf(optional)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({
    description:
      "A new premium amount, for the premiums still to pay; its bill's amount follows",
  })
  @ValidateIf(optional)
  @Matches(MONEY)
  amount?: string;

  @ApiPropertyOptional({
    enum: ExpenseFrequency,
    description:
      'Only while no premium is recorded in the app and no bill is attached',
  })
  @ValidateIf(optional)
  @IsEnum(ExpenseFrequency)
  frequency?: ExpenseFrequency;

  @ApiPropertyOptional({
    description: 'Only while no premium is recorded in the app',
  })
  @ValidateIf(optional)
  @Matches(DATE)
  firstDueDate?: string;

  @ApiPropertyOptional({
    description: 'At least the premiums already paid',
  })
  @ValidateIf(optional)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1200)
  totalPremiums?: number;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Attach an existing recurring bill (importing its payments), or null to detach the bill. Detaching drops the imported payments and keeps the ones recorded in the app.',
  })
  @ValidateIf(nullable)
  @IsUUID()
  recurringExpenseId?: string | null;
}

export class PayPremiumDto {
  @ApiPropertyOptional({
    example: '2026-12-15',
    description:
      'A premium without a bill: the date it was paid (required). A premium with a bill is paid now, from the bill, so leave it out.',
  })
  @ValidateIf(optional)
  @Matches(DATE)
  date?: string;

  @IsPostedAt()
  postedAt?: string;

  @ApiPropertyOptional({
    description:
      "A premium without a bill: the wallet it was paid from; without one, the book's main wallet.",
  })
  @ValidateIf(optional)
  @IsUUID()
  walletId?: string;

  @ApiPropertyOptional()
  @ValidateIf(optional)
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export const PREMIUM_CLOSE_KINDS = [
  PremiumStatus.MATURED,
  PremiumStatus.SURRENDERED,
] as const;
export type PremiumCloseKind = (typeof PREMIUM_CLOSE_KINDS)[number];

export class ClosePremiumDto {
  @ApiProperty({ enum: PREMIUM_CLOSE_KINDS })
  @IsIn(PREMIUM_CLOSE_KINDS)
  kind: PremiumCloseKind;

  @ApiProperty({ example: '850000.00', description: 'The payout received' })
  @Matches(MONEY)
  amount: string;

  @ApiProperty({ example: '2036-03-10' })
  @Matches(DATE)
  date: string;

  @IsPostedAt()
  postedAt?: string;

  @ApiPropertyOptional({
    description:
      "The wallet the payout went into; without one, the book's main wallet.",
  })
  @ValidateIf(optional)
  @IsUUID()
  walletId?: string;

  @ApiPropertyOptional()
  @ValidateIf(optional)
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class PremiumBookQueryDto {
  @ApiProperty()
  @IsUUID()
  bookId: string;
}

export class PremiumQueryDto extends PremiumBookQueryDto {
  @ApiPropertyOptional({ enum: PremiumStatus })
  @ValidateIf(optional)
  @IsEnum(PremiumStatus)
  status?: PremiumStatus;
}
