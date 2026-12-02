import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IsPostedAt, postedAtFor } from './posted-at';

class Payment {
  @IsPostedAt()
  postedAt?: string;
}

const errors = async (postedAt: unknown) =>
  validate(plainToInstance(Payment, { postedAt }));

describe('postedAt', () => {
  const now = new Date('2026-12-02T11:00:00.000Z'); // 5:00 PM in Dhaka

  it('posts at the moment the device sent', () => {
    expect(
      postedAtFor('2026-12-02', '2026-12-02T10:59:30.000Z', now).toISOString(),
    ).toBe('2026-12-02T10:59:30.000Z');
  });

  it('lets the device decide which day is today, in any time zone', () => {
    // 1:00 AM on Dec 3 in Dhaka, while it is still Dec 2 in UTC.
    expect(
      postedAtFor(
        '2026-12-03',
        '2026-12-02T19:00:00+00:00',
        new Date('2026-12-02T19:00:00Z'),
      ).toISOString(),
    ).toBe('2026-12-02T19:00:00.000Z');
    // 9:00 PM on Dec 2 in London, while it is already Dec 3 in Dhaka.
    expect(
      postedAtFor(
        '2026-12-02',
        '2026-12-02T21:00:00Z',
        new Date('2026-12-02T21:00:00Z'),
      ).toISOString(),
    ).toBe('2026-12-02T21:00:00.000Z');
  });

  it('accepts a back-dated payment at the time it was recorded', () => {
    expect(
      postedAtFor('2026-11-10', '2026-11-10T11:00:00Z', now).toISOString(),
    ).toBe('2026-11-10T11:00:00.000Z');
  });

  it('posts a device clock a little fast at the server time', () => {
    expect(
      postedAtFor('2026-12-02', '2026-12-02T11:04:00Z', now).toISOString(),
    ).toBe(now.toISOString());
  });

  it('rejects a moment in the future', () => {
    expect(() =>
      postedAtFor('2026-12-02', '2026-12-02T11:06:00Z', now),
    ).toThrow('future');
  });

  it('rejects a moment that is not on the payment date in any time zone', () => {
    expect(() =>
      postedAtFor('2026-11-10', '2026-12-02T10:00:00Z', now),
    ).toThrow(BadRequestException);
    // Dec 2 starts at 10:00 UTC on Dec 1 (UTC+14) and ends at 12:00 UTC on Dec 3 (UTC−12).
    expect(() =>
      postedAtFor('2026-12-02', '2026-12-01T09:59:59Z', now),
    ).toThrow('payment date');
    expect(
      postedAtFor('2026-12-02', '2026-12-01T10:00:00Z', now).toISOString(),
    ).toBe('2026-12-01T10:00:00.000Z');
  });

  it('accepts timestamps with a time zone and rejects anything else', async () => {
    expect(await errors(undefined)).toHaveLength(0);
    expect(await errors('2026-12-02T11:00:00.000Z')).toHaveLength(0);
    expect(await errors('2026-12-02T17:00:00+06:00')).toHaveLength(0);
    for (const invalid of [
      '2026-12-02',
      '2026-12-02T11:00:00',
      '2026-02-30T11:00:00Z',
      'yesterday',
      null,
      1764673200000,
    ])
      expect(await errors(invalid)).not.toHaveLength(0);
  });
});
