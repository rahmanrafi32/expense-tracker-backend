import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsUUID, ValidateIf } from 'class-validator';

export class ExportTransactionsQueryDto {
  @ApiProperty()
  @IsUUID()
  bookId: string;

  @ApiPropertyOptional({
    description: 'Inclusive start of the period, as an ISO 8601 timestamp',
    example: '2026-01-01T00:00:00.000Z',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    description: 'Inclusive end of the period, as an ISO 8601 timestamp',
    example: '2026-12-31T23:59:59.999Z',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsISO8601({ strict: true })
  to?: string;
}
