import { appToday, postingTime } from './date';

describe('app dates', () => {
  afterEach(() => jest.useRealTimers());

  it('takes today from the app time zone, not UTC', () => {
    jest.useFakeTimers();
    // 1:00 AM on Nov 17 in Dhaka is still Nov 16 in UTC.
    jest.setSystemTime(new Date('2026-11-16T19:00:00Z'));
    expect(appToday()).toBe('2026-11-17');
  });

  it('posts today’s payments at the current time and earlier ones at Dhaka noon', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-16T09:30:00Z'));
    expect(postingTime('2026-11-16', '2026-11-16').toISOString()).toBe(
      '2026-11-16T09:30:00.000Z',
    );
    expect(postingTime('2026-11-10', '2026-11-16').toISOString()).toBe(
      '2026-11-10T06:00:00.000Z',
    );
  });
});
