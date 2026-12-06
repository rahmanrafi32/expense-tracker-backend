import { IsInt, IsNumber, IsOptional, IsUUID, Min, Max } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class GetCashFlowDto {
  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsUUID()
  bookId: string;

  @ApiProperty({
    example: 90,
    description:
      'Number of days to project using historical income and ordinary-spending averages',
    required: false,
    default: 90,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(30)
  @Max(365)
  days?: number;
}

export class CashFlowDayDto {
  date: string;
  balance: number;
  isShortfall: boolean;
}

export class GetCashFlowMonthsDto {
  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsUUID()
  bookId: string;

  @ApiProperty({
    example: 3,
    description:
      'How many full calendar months to project after the rest of this month',
    required: false,
    default: 3,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  months?: number;
}

/** One projected month. Money going out (spending, bills, to savings) is a positive amount. */
export class CashFlowMonthDto {
  /** YYYY-MM. */
  month: string;
  /** The balance at the start of the month. */
  openingBalance: number;
  /** Planned income, or the average monthly income. */
  income: number;
  /** Planned expenses and the average day-to-day spending. */
  spending: number;
  /** Recurring bills due, and what sinking funds still need by their deadlines. */
  bills: number;
  /** Recurring transfers to savings (ESCROW) books, and DPS installments. */
  toSavings: number;
  /** Everything else, signed (positive comes in): loans, DPS payouts, other transfers. */
  other: number;
  endBalance: number;
  /** The lowest balance on any day of the month. */
  lowestBalance: number;
  /** YYYY-MM-DD of the first day the balance is below zero, or null when it never is. */
  shortfallDate: string | null;
  /** True for the current month, which is projected from tomorrow only. */
  partial: boolean;
}
