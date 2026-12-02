import { applyDecorators, BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, Matches, ValidateIf } from 'class-validator';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** How far a device clock may run ahead of the server's before its time counts as the future. */
export const CLOCK_SKEW_MS = 5 * 60_000;

/** A full timestamp with a time zone (`Z` or `±hh:mm`); a bare date is not a moment. */
export const TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * The optional `postedAt` of a date-only payment (loans, DPS): the moment the device recorded
 * it, sent as an ISO timestamp. It sets the time of the payment's cash row, while the payment
 * keeps `date` as its calendar date.
 */
export const IsPostedAt = () =>
  applyDecorators(
    ApiPropertyOptional({
      example: '2026-11-16T11:00:00.000Z',
      description:
        'When the payment was recorded, from the device. Sets the time of its cash row; the calendar date stays `date`.',
    }),
    ValidateIf((_object: unknown, value: unknown) => value !== undefined),
    Matches(TIMESTAMP, {
      message: 'postedAt must be a timestamp with a time zone',
    }),
    IsISO8601({ strict: true }),
  );

/**
 * When the cash of a payment dated `day` (`YYYY-MM-DD`) is posted, from the device's
 * `postedAt`. Only the device knows the user's time zone, so the server never works out which
 * day is "today". It only checks that:
 * - `postedAt` falls on `day` in some time zone (UTC−12 to UTC+14), so the two cannot disagree;
 * - `postedAt` is not in the future, allowing for a device clock a few minutes fast.
 * A time up to that allowance ahead is posted at the server's current time instead.
 */
export function postedAtFor(
  day: string,
  postedAt: string,
  now = new Date(),
): Date {
  const moment = new Date(postedAt);
  if (!Number.isFinite(moment.getTime()))
    throw new BadRequestException('Invalid postedAt');
  if (moment.getTime() > now.getTime() + CLOCK_SKEW_MS)
    throw new BadRequestException('Actual payments cannot be future dated');

  const dayStart = Date.parse(`${day}T00:00:00.000Z`);
  // The calendar day starts first at UTC+14 and ends last at UTC−12.
  const earliest = dayStart - 14 * HOUR_MS;
  const latest = dayStart + DAY_MS + 12 * HOUR_MS;
  if (moment.getTime() < earliest || moment.getTime() >= latest)
    throw new BadRequestException('postedAt must fall on the payment date');

  return moment > now ? now : moment;
}
