import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsIn } from 'class-validator';

export const BOOK_SUMMARIES = ['recurring', 'dps', 'emergency'] as const;
export type BookSummaryName = (typeof BOOK_SUMMARIES)[number];

export class BookSummariesQueryDto {
  @ApiProperty({
    description: 'The summaries to return, separated by commas',
    example: 'recurring,dps',
    type: String,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',') : value,
  )
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(BOOK_SUMMARIES, { each: true })
  include: BookSummaryName[];
}
